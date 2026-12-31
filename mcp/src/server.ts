import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { EXPENSE_CATEGORIES } from './categories.ts';
import { type SplitProClient, SplitProApiError } from './client.ts';
import { type ExpensePlan, type NewExpenseInput, planExpense } from './split.ts';

export const SERVER_NAME = 'splitpro';
export const SERVER_VERSION = '0.1.0';

const AMOUNTS_NOTE =
  'Amounts in the result are in the currency’s smallest unit (e.g. 4250 BRL = 42.50 BRL).';

const PROFILE_FIELDS = [
  'id',
  'name',
  'email',
  'image',
  'currency',
  'defaultCurrency',
  'preferredLanguage',
] as const;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  'object' === typeof value && null !== value && !Array.isArray(value);

/**
 * Keys never passed to the client: `publicId` is a group invite token (anyone
 * signed in who has it can join the group), and the others are bank link
 * credentials. Tools only need numeric ids.
 */
const OMITTED_KEYS = new Set(['publicId', 'obapiProviderId', 'bankingId']);

const omitSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(omitSecrets);
  }
  if ('object' === typeof value && null !== value) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !OMITTED_KEYS.has(key))
        .map(([key, item]) => [key, omitSecrets(item)]),
    );
  }
  return value;
};

const json = (data: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(omitSecrets(data), null, 2) }],
});

const failure = (error: unknown): CallToolResult => {
  const message =
    error instanceof SplitProApiError
      ? `SplitPro API error (HTTP ${error.status}${error.code ? `, ${error.code}` : ''}): ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
  return { isError: true, content: [{ type: 'text', text: message }] };
};

/**
 * A 4xx that SplitPro itself sent (it carries a tRPC error code) means the
 * expense was rejected and not saved, and so does a rejected API key (401).
 * Anything else (timeout, dropped connection, 5xx, a proxy's own 4xx page, an
 * unreadable answer) can happen after SplitPro already saved it.
 */
const isDefiniteFailure = (error: unknown): boolean =>
  error instanceof SplitProApiError &&
  400 <= error.status &&
  500 > error.status &&
  (undefined !== error.code || 401 === error.status);

const uncertainWrite = (error: unknown): CallToolResult => {
  const detail = failure(error).content[0];
  const reason = detail && 'text' === detail.type ? ` (${detail.text})` : '';
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text:
          `The outcome is unknown: SplitPro may or may not have saved the expense${reason}. ` +
          'Do not retry yet. Check for it first with splitpro_list_expenses, using the ' +
          'groupId (or friendId) it was added to: the default list only shows expenses you ' +
          'take part in. Not finding it does not prove it failed, so ask the user before ' +
          'adding it again.',
      },
    ],
  };
};

const run = async (action: () => Promise<unknown>): Promise<CallToolResult> => {
  try {
    return json(await action());
  } catch (error) {
    return failure(error);
  }
};

const id = z.number().int().nonnegative();

const cursorSchema = z
  .object({ date: z.string(), id: z.string() })
  .optional()
  .describe('The nextCursor from a previous page, to fetch the next one.');

// A string, not a number: a JSON number is rounded to a double before the tool sees it.
const amountSchema = z
  .string()
  .describe('Decimal amount as a string, in the currency’s normal units, e.g. "42.50". Not cents.');

const newExpenseShape = {
  name: z.string().min(1).max(200).describe('What the expense was for, e.g. "Groceries".'),
  amount: amountSchema,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .describe('ISO currency code, e.g. BRL, COP, USD.'),
  paidBy: id.describe('User id of the person who paid. Use splitpro_get_me for your own id.'),
  groupId: id
    .nullable()
    .describe('Group id from splitpro_list_groups, or null for an expense outside any group.'),
  category: z.enum(EXPENSE_CATEGORIES).default('general'),
  split: z
    .discriminatedUnion('type', [
      z.object({
        type: z.literal('equal'),
        userIds: z
          .array(id)
          .min(1)
          .describe('Everyone who shares the cost equally, including the payer if they share it.'),
      }),
      z.object({
        type: z.literal('exact'),
        shares: z
          .array(z.object({ userId: id, amount: amountSchema }))
          .min(1)
          .describe('Each person’s share of the cost. The shares must add up to the amount.'),
      }),
    ])
    .describe('How the cost is shared.'),
  expenseDate: z
    .string()
    .optional()
    .describe('YYYY-MM-DD, or an ISO 8601 timestamp with an offset. Defaults to now.'),
  note: z.string().max(5000).optional().describe('Optional first comment on the expense.'),
};

/**
 * Builds the SplitPro MCP server. Read tools are marked read-only; the single
 * write tool, `splitpro_add_expense`, only ever creates new expenses (it never
 * sends an `expenseId`, so it cannot overwrite an existing one).
 */
export const createSplitProServer = (client: SplitProClient): McpServer => {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Tools for the user’s SplitPro account (a Splitwise-like app for sharing expenses). ' +
        'Read tools never change data. splitpro_add_expense creates a real expense that other ' +
        'people in the group see, so call splitpro_preview_expense first, show the user the ' +
        'split, and only add it once they agree. ' +
        AMOUNTS_NOTE,
    },
  );

  server.registerTool(
    'splitpro_get_me',
    {
      title: 'Get my SplitPro profile',
      description: 'Your own SplitPro profile, including your user id and default currency.',
      annotations: READ_ONLY,
    },
    () =>
      run(async () => {
        // user.me is the session user, which includes bank link credentials
        // (obapiProviderId can hold a Plaid access token). Return only safe fields.
        const me = await client.query<Record<string, unknown>>('user.me');
        return Object.fromEntries(
          PROFILE_FIELDS.filter((field) => field in me).map((field) => [field, me[field]]),
        );
      }),
  );

  server.registerTool(
    'splitpro_list_groups',
    {
      title: 'List groups',
      description: `All SplitPro groups you belong to. ${AMOUNTS_NOTE}`,
      annotations: READ_ONLY,
    },
    () => run(() => client.query('group.getAllGroups')),
  );

  server.registerTool(
    'splitpro_get_group',
    {
      title: 'Get group details',
      description: `One group with its members (and their user ids) and balances. ${AMOUNTS_NOTE}`,
      inputSchema: { groupId: id },
      annotations: READ_ONLY,
    },
    ({ groupId }) => run(() => client.query('group.getGroupDetails', { groupId })),
  );

  server.registerTool(
    'splitpro_list_friends',
    {
      title: 'List friends',
      description: `People you share expenses with, with their user ids and balances. ${AMOUNTS_NOTE}`,
      annotations: READ_ONLY,
    },
    () => run(() => client.query('user.getFriends')),
  );

  server.registerTool(
    'splitpro_get_balances',
    {
      title: 'Get balances',
      description:
        'Who owes whom. Without friendId: your balance with each friend across all groups. ' +
        'With friendId: your balances with that friend, per group. Positive means they owe ' +
        `you, negative means you owe them. ${AMOUNTS_NOTE}`,
      inputSchema: { friendId: id.optional() },
      annotations: READ_ONLY,
    },
    ({ friendId }) =>
      run(() =>
        undefined === friendId
          ? client.query('expense.getBalances')
          : client.query('user.getBalancesWithFriend', { friendId }),
      ),
  );

  server.registerTool(
    'splitpro_list_expenses',
    {
      title: 'List expenses',
      description:
        'Expenses, newest first, one page at a time. Filter by groupId or friendId (not both), ' +
        'search by name, or set paidByMe for only the expenses you paid. Pass nextCursor ' +
        `from the result as cursor to get the next page. ${AMOUNTS_NOTE}`,
      inputSchema: {
        groupId: id.optional(),
        friendId: id.optional(),
        search: z.string().optional(),
        paidByMe: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).default(20),
        cursor: cursorSchema,
      },
      annotations: READ_ONLY,
    },
    ({ groupId, friendId, search, paidByMe, limit, cursor }) =>
      run(async () => {
        if (undefined !== groupId && undefined !== friendId) {
          throw new Error('Pass groupId or friendId, not both.');
        }
        if (paidByMe) {
          if (undefined !== groupId || undefined !== friendId || search) {
            throw new Error('paidByMe cannot be combined with groupId, friendId or search.');
          }
          return client.query('user.getOwnExpenses', { limit, cursor });
        }
        if (undefined !== groupId) {
          return client.query('expense.getGroupExpenses', { groupId, search, limit, cursor });
        }
        if (undefined !== friendId) {
          return client.query('expense.getExpensesWithFriend', {
            friendId,
            search,
            limit,
            cursor,
          });
        }
        return client.query('expense.getAllExpenses', { search, limit, cursor });
      }),
  );

  server.registerTool(
    'splitpro_get_expense',
    {
      title: 'Get expense details',
      description: `One expense with who paid, each participant’s balance and comments. ${AMOUNTS_NOTE}`,
      inputSchema: { expenseId: z.string().min(1) },
      annotations: READ_ONLY,
    },
    ({ expenseId }) => run(() => client.query('expense.getExpenseDetails', { expenseId })),
  );

  server.registerTool(
    'splitpro_preview_expense',
    {
      title: 'Preview a new expense (does not save)',
      description:
        'Works out how a new expense would be split and returns the exact request ' +
        'splitpro_add_expense would send, without saving anything. Use it to check the ' +
        'split with the user first.',
      inputSchema: newExpenseShape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    (input) => run(() => Promise.resolve(planExpense(input satisfies NewExpenseInput))),
  );

  server.registerTool(
    'splitpro_add_expense',
    {
      title: 'Add expense (writes to SplitPro)',
      description:
        'WRITE: creates a new expense in SplitPro that changes balances and is visible to ' +
        'everyone in it. It never edits or deletes existing expenses. Get the user’s OK on ' +
        'the split (see splitpro_preview_expense) before calling it, and call it once per ' +
        'expense: calling it twice creates two expenses. An expense without a group must ' +
        'include you, as the payer or with a share.',
      inputSchema: newExpenseShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input, { signal }) => {
      let plan: ExpensePlan;
      try {
        plan = planExpense(input);
      } catch (error) {
        return failure(error);
      }
      if (null === plan.payload.groupId) {
        // Without a group, an expense you have no balance in shows up in none of your lists,
        // so after a lost reply there would be no way to check whether it was saved.
        let myId: unknown;
        try {
          myId = (await client.query<Record<string, unknown>>('user.me')).id;
        } catch (error) {
          return failure(error);
        }
        const mine = plan.payload.participants.some(
          ({ userId, amount }) => userId === myId && '0' !== amount,
        );
        if (!mine) {
          return failure(
            new Error(
              'An expense without a group must include you, as the payer or with a share. ' +
                'Add it to a group, or include yourself.',
            ),
          );
        }
      }
      // The user.me lookup above awaits, so the client may have cancelled meanwhile. Stop
      // before the write: a cancel that arrives after the POST can't undo the expense.
      if (signal.aborted) {
        return failure(new Error('Cancelled before anything was sent. Nothing was saved.'));
      }
      try {
        const result = await client.mutate<unknown>('expense.addOrEditExpense', [plan.payload]);
        const created = Array.isArray(result) && 1 === result.length ? result[0] : undefined;
        if (!isRecord(created) || 'string' !== typeof created.id || '' === created.id) {
          return uncertainWrite(new Error('SplitPro did not return the created expense'));
        }
        return json({ added: plan.summary, expense: created });
      } catch (error) {
        return isDefiniteFailure(error) ? failure(error) : uncertainWrite(error);
      }
    },
  );

  return server;
};
