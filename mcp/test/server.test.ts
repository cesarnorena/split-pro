import assert from 'node:assert/strict';
import { type AddressInfo } from 'node:net';
import { type IncomingMessage, type Server, createServer } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { SplitProClient } from '../src/client.ts';
import { createSplitProServer } from '../src/server.ts';

const API_KEY = 'spro_test_secret';

interface RecordedRequest {
  method: string;
  procedure: string;
  input: unknown;
  body: unknown;
  authorization: string | undefined;
}

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as unknown) : undefined;
};

/** A stand-in for SplitPro's `/api/v1` handler that records every request. */
const startFakeSplitPro = async () => {
  const requests: RecordedRequest[] = [];
  const responses = new Map<string, { status: number; body: unknown }>();
  /** Runs before the fake answers a procedure, e.g. to cancel or delay. */
  const hooks = new Map<string, () => Promise<void>>();

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const procedure = url.pathname.replace('/api/v1/', '');
    const input = url.searchParams.get('input');
    requests.push({
      method: req.method ?? '',
      procedure,
      input: input ? (JSON.parse(input) as unknown) : undefined,
      body: await readBody(req),
      authorization: req.headers.authorization,
    });

    await hooks.get(procedure)?.();
    const reply = responses.get(procedure) ?? {
      status: 200,
      body: { result: { data: { procedure } } },
    };
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, requests, responses, hooks, baseUrl: `http://127.0.0.1:${port}` };
};

describe('SplitPro MCP server', () => {
  let fake: Awaited<ReturnType<typeof startFakeSplitPro>>;
  let client: Client;

  before(async () => {
    fake = await startFakeSplitPro();
    const server = createSplitProServer(
      new SplitProClient({ baseUrl: fake.baseUrl, apiKey: API_KEY }),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  after(async () => {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  });

  beforeEach(() => {
    fake.requests.length = 0;
    fake.responses.clear();
    fake.hooks.clear();
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [first] = result.content as { type: string; text: string }[];
    return { isError: Boolean(result.isError), text: first?.text ?? '' };
  };

  it('exposes read tools as read-only and one clearly named write tool', async () => {
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    assert.deepEqual([...byName.keys()].sort(), [
      'splitpro_add_expense',
      'splitpro_get_balances',
      'splitpro_get_expense',
      'splitpro_get_group',
      'splitpro_get_me',
      'splitpro_list_expenses',
      'splitpro_list_friends',
      'splitpro_list_groups',
      'splitpro_preview_expense',
    ]);

    const readOnly = tools.filter((tool) => false !== tool.annotations?.readOnlyHint);
    assert.equal(readOnly.length, 8);

    const add = byName.get('splitpro_add_expense');
    assert.equal(add?.annotations?.readOnlyHint, false);
    assert.equal(add?.annotations?.idempotentHint, false);
    assert.match(add?.description ?? '', /^WRITE:/);
    assert.match(add?.title ?? '', /writes to SplitPro/);
  });

  it('sends the API key as a Bearer token and returns the data', async () => {
    fake.responses.set('expense.getBalances', {
      status: 200,
      body: { result: { data: [{ friendId: 2, currency: 'BRL', amount: 5000 }] } },
    });
    const result = await call('splitpro_get_balances');

    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.text), [{ friendId: 2, currency: 'BRL', amount: 5000 }]);
    assert.deepEqual(fake.requests, [
      {
        method: 'GET',
        procedure: 'expense.getBalances',
        input: undefined,
        body: undefined,
        authorization: `Bearer ${API_KEY}`,
      },
    ]);
  });

  it('asks for per-group balances when a friend is given', async () => {
    await call('splitpro_get_balances', { friendId: 2 });
    assert.equal(fake.requests[0]?.procedure, 'user.getBalancesWithFriend');
    assert.deepEqual(fake.requests[0]?.input, { friendId: 2 });
  });

  it('routes list_expenses to the right endpoint with pagination', async () => {
    const cursor = { date: '2026-12-01T00:00:00.000Z', id: 'abc' };
    await call('splitpro_list_expenses');
    await call('splitpro_list_expenses', { groupId: 7, search: 'mercado', cursor });
    await call('splitpro_list_expenses', { friendId: 2, limit: 5 });
    await call('splitpro_list_expenses', { paidByMe: true });

    assert.deepEqual(
      fake.requests.map(({ procedure, input }) => ({ procedure, input })),
      [
        { procedure: 'expense.getAllExpenses', input: { limit: 20 } },
        {
          procedure: 'expense.getGroupExpenses',
          input: { groupId: 7, search: 'mercado', limit: 20, cursor },
        },
        { procedure: 'expense.getExpensesWithFriend', input: { friendId: 2, limit: 5 } },
        { procedure: 'user.getOwnExpenses', input: { limit: 20 } },
      ],
    );
  });

  it('rejects conflicting list filters without calling the API', async () => {
    const result = await call('splitpro_list_expenses', { groupId: 7, friendId: 2 });
    assert.equal(result.isError, true);
    assert.match(result.text, /not both/);
    assert.equal(fake.requests.length, 0);
  });

  it('maps the remaining read tools to their endpoints', async () => {
    await call('splitpro_get_me');
    await call('splitpro_list_groups');
    await call('splitpro_get_group', { groupId: 7 });
    await call('splitpro_list_friends');
    await call('splitpro_get_expense', { expenseId: 'exp_1' });

    assert.deepEqual(
      fake.requests.map(({ method, procedure, input }) => ({ method, procedure, input })),
      [
        { method: 'GET', procedure: 'user.me', input: undefined },
        { method: 'GET', procedure: 'group.getAllGroups', input: undefined },
        { method: 'GET', procedure: 'group.getGroupDetails', input: { groupId: 7 } },
        { method: 'GET', procedure: 'user.getFriends', input: undefined },
        { method: 'GET', procedure: 'expense.getExpenseDetails', input: { expenseId: 'exp_1' } },
      ],
    );
  });

  const expense = {
    name: 'Mercado',
    amount: '87.30',
    currency: 'BRL',
    paidBy: 1,
    groupId: 7,
    category: 'groceries',
    split: { type: 'equal', userIds: [1, 2] },
  };

  it('previews an expense without calling the API', async () => {
    const result = await call('splitpro_preview_expense', expense);

    assert.equal(result.isError, false);
    const plan = JSON.parse(result.text) as { payload: unknown; summary: string };
    assert.match(plan.summary, /87.30 BRL paid by user 1 in group 7/);
    assert.equal(fake.requests.length, 0);
  });

  it('adds an expense with one POST and no expenseId', async () => {
    fake.responses.set('expense.addOrEditExpense', {
      status: 200,
      body: { result: { data: [{ id: 'new_1', name: 'Mercado' }] } },
    });
    const result = await call('splitpro_add_expense', expense);

    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.text).expense, { id: 'new_1', name: 'Mercado' });
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0]?.method, 'POST');
    assert.deepEqual(fake.requests[0]?.body, [
      {
        name: 'Mercado',
        amount: '8730',
        currency: 'BRL',
        paidBy: 1,
        groupId: 7,
        category: 'groceries',
        splitType: 'EQUAL',
        participants: [
          { userId: 1, amount: '4365' },
          { userId: 2, amount: '-4365' },
        ],
      },
    ]);
  });

  it('does not call the API when the split is invalid', async () => {
    const result = await call('splitpro_add_expense', {
      ...expense,
      split: { type: 'exact', shares: [{ userId: 1, amount: '10' }] },
    });
    assert.equal(result.isError, true);
    assert.match(result.text, /add up to/);
    assert.equal(fake.requests.length, 0);
  });

  it('reports API errors without leaking the key', async () => {
    fake.responses.set('group.getGroupDetails', {
      status: 403,
      body: {
        error: { message: 'You are not a member of this group', data: { code: 'FORBIDDEN' } },
      },
    });
    fake.responses.set('user.me', { status: 401, body: {} });

    const forbidden = await call('splitpro_get_group', { groupId: 99 });
    assert.equal(forbidden.isError, true);
    assert.equal(
      forbidden.text,
      'SplitPro API error (HTTP 403, FORBIDDEN): You are not a member of this group',
    );

    const unauthorized = await call('splitpro_get_me');
    assert.equal(unauthorized.isError, true);
    assert.match(unauthorized.text, /API key was rejected/);
    assert.doesNotMatch(unauthorized.text, new RegExp(API_KEY));
  });

  it('says the outcome is unknown when an add fails without a clear answer', async () => {
    fake.responses.set('expense.addOrEditExpense', { status: 502, body: {} });
    const unknown = await call('splitpro_add_expense', expense);
    assert.equal(unknown.isError, true);
    assert.match(unknown.text, /outcome is unknown/);
    assert.match(unknown.text, /splitpro_list_expenses/);
    assert.equal(fake.requests.length, 1);

    fake.requests.length = 0;
    fake.responses.set('expense.addOrEditExpense', {
      status: 400,
      body: { error: { message: 'Invalid group', data: { code: 'BAD_REQUEST' } } },
    });
    const rejected = await call('splitpro_add_expense', expense);
    assert.equal(rejected.isError, true);
    assert.equal(rejected.text, 'SplitPro API error (HTTP 400, BAD_REQUEST): Invalid group');

    // A 4xx without SplitPro's error code may come from a proxy, after SplitPro saved it.
    for (const status of [404, 401]) {
      fake.responses.set('expense.addOrEditExpense', { status, body: {} });
      const proxied = await call('splitpro_add_expense', expense);
      assert.equal(proxied.isError, true);
      assert.match(proxied.text, /outcome is unknown/, `HTTP ${status}`);
    }

    // SplitPro's own key rejection carries its UNAUTHORIZED code and is definite.
    fake.responses.set('expense.addOrEditExpense', {
      status: 401,
      body: { error: { message: 'UNAUTHORIZED', data: { code: 'UNAUTHORIZED' } } },
    });
    const unauthorized = await call('splitpro_add_expense', expense);
    assert.equal(unauthorized.isError, true);
    assert.doesNotMatch(unauthorized.text, /outcome is unknown/);
  });

  it('only accepts amounts as strings', async () => {
    // Depending on the SDK version, invalid input is an error result or a thrown error.
    const rejected = await client
      .callTool({ name: 'splitpro_add_expense', arguments: { ...expense, amount: 87.3 } })
      .then(
        (result) => Boolean(result.isError),
        () => true,
      );
    assert.equal(rejected, true);
    assert.equal(fake.requests.length, 0);
  });

  it('returns only safe profile fields, never bank credentials', async () => {
    fake.responses.set('user.me', {
      status: 200,
      body: {
        result: {
          data: {
            id: 1,
            name: 'Ana',
            currency: 'BRL',
            obapiProviderId: 'access-sandbox-dummy-token',
            bankingId: 'bank_1',
          },
        },
      },
    });
    const result = await call('splitpro_get_me');
    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.text), { id: 1, name: 'Ana', currency: 'BRL' });
    assert.doesNotMatch(result.text, /access-sandbox-dummy-token|bank_1/);
  });

  it('treats a success without the created expense as an unknown outcome', async () => {
    fake.responses.set('expense.addOrEditExpense', { status: 200, body: { result: { data: [] } } });
    const result = await call('splitpro_add_expense', expense);
    assert.equal(result.isError, true);
    assert.match(result.text, /outcome is unknown/);
  });

  it('never passes group invite tokens to the client, even nested', async () => {
    fake.responses.set('group.getGroupDetails', {
      status: 200,
      body: {
        result: {
          data: {
            id: 7,
            name: 'Casa',
            publicId: 'invite_dummy',
            groupUsers: [{ group: { id: 7, publicId: 'invite_dummy' } }],
          },
        },
      },
    });
    const result = await call('splitpro_get_group', { groupId: 7 });
    assert.equal(result.isError, false);
    assert.doesNotMatch(result.text, /publicId|invite_dummy/);
    assert.deepEqual(JSON.parse(result.text), {
      id: 7,
      name: 'Casa',
      groupUsers: [{ group: { id: 7 } }],
    });
  });

  it('refuses an expense without a group that does not include the caller', async () => {
    fake.responses.set('user.me', { status: 200, body: { result: { data: { id: 9 } } } });
    const refused = await call('splitpro_add_expense', { ...expense, groupId: null });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /must include you/);
    assert.deepEqual(
      fake.requests.map(({ procedure }) => procedure),
      ['user.me'],
    );

    fake.requests.length = 0;
    fake.responses.set('user.me', { status: 200, body: { result: { data: { id: 2 } } } });
    fake.responses.set('expense.addOrEditExpense', {
      status: 200,
      body: { result: { data: [{ id: 'new_2', name: 'Mercado' }] } },
    });
    const added = await call('splitpro_add_expense', { ...expense, groupId: null });
    assert.equal(added.isError, false);
    assert.deepEqual(
      fake.requests.map(({ procedure }) => procedure),
      ['user.me', 'expense.addOrEditExpense'],
    );
  });

  it('does not save an ungrouped expense when the call is cancelled during the user lookup', async () => {
    const controller = new AbortController();
    fake.responses.set('user.me', { status: 200, body: { result: { data: { id: 1 } } } });
    fake.hooks.set('user.me', async () => {
      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await assert.rejects(
      client.callTool(
        { name: 'splitpro_add_expense', arguments: { ...expense, groupId: null } },
        undefined,
        { signal: controller.signal },
      ),
    );
    // Give the server's handler time to finish after the lookup returns.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(
      fake.requests.map(({ procedure }) => procedure),
      ['user.me'],
    );
  });
});
