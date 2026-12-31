import { type ExpenseCategory } from './categories.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export type SplitInput =
  | { type: 'equal'; userIds: number[] }
  | { type: 'exact'; shares: { userId: number; amount: string | number }[] };

export interface NewExpenseInput {
  name: string;
  amount: string | number;
  currency: string;
  paidBy: number;
  groupId: number | null;
  category: ExpenseCategory;
  split: SplitInput;
  expenseDate?: string;
  note?: string;
}

/** Request body item for `POST /api/v1/expense.addOrEditExpense`. */
export interface ExpensePayload {
  name: string;
  amount: string;
  currency: string;
  paidBy: number;
  groupId: number | null;
  category: string;
  splitType: 'EQUAL' | 'EXACT';
  participants: { userId: number; amount: string }[];
  expenseDate?: string;
  initialComment?: string;
}

export interface ExpensePlan {
  payload: ExpensePayload;
  /** Each person's share of the cost as a decimal string, payer included. */
  shares: { userId: number; share: string }[];
  summary: string;
}

/** Splits `total` equally; leftover units go to the first people listed. */
const splitEqually = (total: bigint, userIds: number[]): bigint[] => {
  const count = BigInt(userIds.length);
  const base = total / count;
  const remainder = total % count;
  return userIds.map((_, index) => base + (BigInt(index) < remainder ? 1n : 0n));
};

const assertUnique = (userIds: number[]) => {
  if (new Set(userIds).size !== userIds.length) {
    throw new Error('Each person can only appear once in the split.');
  }
};

const parseExpenseDate = (value: string): string => {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid expense date "${value}". Use YYYY-MM-DD or an ISO 8601 timestamp.`);
  }
  return date.toISOString();
};

/**
 * Turns a human-friendly expense description into the payload SplitPro's API
 * expects. A participant's `amount` is their net balance from the expense: the
 * payer is owed `total - ownShare`, everyone else owes their share (negative).
 * The balances always add up to zero, which the API enforces.
 */
export const planExpense = (input: NewExpenseInput): ExpensePlan => {
  const name = input.name.trim();
  if ('' === name) {
    throw new Error('The expense needs a name.');
  }

  const { currency } = input;
  const total = toMinorUnits(input.amount, currency);

  const shares: { userId: number; share: bigint }[] =
    'equal' === input.split.type
      ? (() => {
          const { userIds } = input.split;
          if (0 === userIds.length) {
            throw new Error('List at least one person to split the expense between.');
          }
          assertUnique(userIds);
          const amounts = splitEqually(total, userIds);
          return userIds.map((userId, index) => ({ userId, share: amounts[index] ?? 0n }));
        })()
      : (() => {
          const exact = input.split.shares;
          if (0 === exact.length) {
            throw new Error('List at least one share.');
          }
          assertUnique(exact.map(({ userId }) => userId));
          const parsed = exact.map(({ userId, amount }) => ({
            userId,
            share: 0 === Number(amount) ? 0n : toMinorUnits(amount, currency),
          }));
          const sum = parsed.reduce((acc, { share }) => acc + share, 0n);
          if (sum !== total) {
            throw new Error(
              `The shares add up to ${fromMinorUnits(sum, currency)} ${currency}, ` +
                `but the expense is ${fromMinorUnits(total, currency)} ${currency}.`,
            );
          }
          return parsed;
        })();

  const involved = new Set([input.paidBy, ...shares.map(({ userId }) => userId)]);
  if (2 > involved.size) {
    throw new Error('An expense needs at least two people: the payer and someone who shares it.');
  }

  const participants = shares.map(({ userId, share }) => ({
    userId,
    amount: (userId === input.paidBy ? total - share : -share).toString(),
  }));
  if (!shares.some(({ userId }) => userId === input.paidBy)) {
    participants.push({ userId: input.paidBy, amount: total.toString() });
  }

  const payload: ExpensePayload = {
    name,
    amount: total.toString(),
    currency,
    paidBy: input.paidBy,
    groupId: input.groupId,
    category: input.category,
    splitType: 'equal' === input.split.type ? 'EQUAL' : 'EXACT',
    participants,
  };
  if (input.expenseDate) {
    payload.expenseDate = parseExpenseDate(input.expenseDate);
  }
  const note = input.note?.trim();
  if (note) {
    payload.initialComment = note;
  }

  const readableShares = shares.map(({ userId, share }) => ({
    userId,
    share: fromMinorUnits(share, currency),
  }));
  const summary =
    `"${name}": ${fromMinorUnits(total, currency)} ${currency} paid by user ${input.paidBy}` +
    `${null === input.groupId ? ' (no group)' : ` in group ${input.groupId}`}, split ` +
    `${'equal' === input.split.type ? 'equally' : 'by exact amounts'}: ` +
    readableShares.map(({ userId, share }) => `user ${userId} ${share}`).join(', ');

  return { payload, shares: readableShares, summary };
};
