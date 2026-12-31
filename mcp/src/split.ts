import { type ExpenseCategory } from './categories.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export type SplitInput =
  | { type: 'equal'; userIds: number[] }
  | { type: 'exact'; shares: { userId: number; amount: string }[] };

export interface NewExpenseInput {
  name: string;
  amount: string;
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

/** The API's limit on any amount in minor units (`expenseAmountSchema` in the app). */
export const MAX_EXPENSE_AMOUNT = 9_223_372_036_854_775_807n;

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

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** True when year-month-day is a real calendar date (no 2026-02-30). */
const isCalendarDate = (year: string, month: string, day: string): boolean => {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
};

/**
 * Accepts YYYY-MM-DD (saved at local noon) or an ISO 8601 timestamp with an
 * explicit offset. `new Date()` would silently roll 2026-02-30 over to March
 * and read an offset-less timestamp in this machine's time zone, so both are
 * rejected instead.
 */
const parseExpenseDate = (value: string): string => {
  const invalid = () =>
    new Error(
      `Invalid expense date "${value}". Use YYYY-MM-DD or an ISO 8601 timestamp with an ` +
        'offset, e.g. 2026-12-30T18:00:00-03:00.',
    );
  const match = DATE_ONLY.exec(value) ?? TIMESTAMP.exec(value);
  if (!match || !isCalendarDate(match[1]!, match[2]!, match[3]!)) {
    throw invalid();
  }
  // A bare date means noon on that day in this machine's time zone, so it shows
  // as the same day to anyone viewing it in that zone (noon UTC is already the
  // next day in Pacific/Auckland).
  const date = DATE_ONLY.test(value)
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)
    : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw invalid();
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
  if (total > MAX_EXPENSE_AMOUNT) {
    throw new Error(
      `The amount is too large for SplitPro (at most ${fromMinorUnits(MAX_EXPENSE_AMOUNT, currency)} ${currency}).`,
    );
  }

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
            share: toMinorUnits(amount, currency, { allowZero: true }),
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

  // SplitPro drops participants whose balance is zero, so an expense where only
  // the payer has a share would leave nobody on it and vanish from the lists.
  if (!shares.some(({ userId, share }) => userId !== input.paidBy && 0n < share)) {
    throw new Error(
      'An expense needs at least two people: the payer and someone else with a share above zero.',
    );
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
    // SplitPro's editor recalculates EQUAL splits and places leftover units its own
    // way, so editing an uneven equal split there could move a cent. Saving it as
    // EXACT keeps the amounts shown in the preview.
    splitType:
      'equal' === input.split.type && 0n === total % BigInt(shares.length) ? 'EQUAL' : 'EXACT',
    participants,
  };
  if (undefined !== input.expenseDate) {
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
