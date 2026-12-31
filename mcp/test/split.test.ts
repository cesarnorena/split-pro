import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type NewExpenseInput, planExpense } from '../src/split.ts';

const base: NewExpenseInput = {
  name: 'Groceries',
  amount: '100.00',
  currency: 'BRL',
  paidBy: 1,
  groupId: 7,
  category: 'groceries',
  split: { type: 'equal', userIds: [1, 2] },
};

const sum = (participants: { amount: string }[]) =>
  participants.reduce((acc, { amount }) => acc + BigInt(amount), 0n);

describe('planExpense', () => {
  it('splits equally between the payer and one other person', () => {
    const { payload, shares } = planExpense(base);
    assert.deepEqual(payload, {
      name: 'Groceries',
      amount: '10000',
      currency: 'BRL',
      paidBy: 1,
      groupId: 7,
      category: 'groceries',
      splitType: 'EQUAL',
      participants: [
        { userId: 1, amount: '5000' },
        { userId: 2, amount: '-5000' },
      ],
    });
    assert.deepEqual(shares, [
      { userId: 1, share: '50.00' },
      { userId: 2, share: '50.00' },
    ]);
  });

  it('gives leftover cents to the first people and still balances to zero', () => {
    const { payload } = planExpense({
      ...base,
      amount: '10',
      split: { type: 'equal', userIds: [1, 2, 3] },
    });
    assert.deepEqual(
      payload.participants.map(({ amount }) => amount),
      ['666', '-333', '-333'],
    );
    assert.equal(sum(payload.participants), 0n);
    // Saved as EXACT so SplitPro's editor keeps these amounts instead of re-splitting.
    assert.equal(payload.splitType, 'EXACT');
  });

  it('adds the payer when they paid for someone else', () => {
    const { payload } = planExpense({ ...base, split: { type: 'equal', userIds: [2] } });
    assert.deepEqual(payload.participants, [
      { userId: 2, amount: '-10000' },
      { userId: 1, amount: '10000' },
    ]);
  });

  it('supports exact shares', () => {
    const { payload } = planExpense({
      ...base,
      split: {
        type: 'exact',
        shares: [
          { userId: 1, amount: '30' },
          { userId: 2, amount: '70' },
        ],
      },
    });
    assert.equal(payload.splitType, 'EXACT');
    assert.deepEqual(payload.participants, [
      { userId: 1, amount: '7000' },
      { userId: 2, amount: '-7000' },
    ]);
  });

  it('allows a zero share in an exact split', () => {
    const { payload } = planExpense({
      ...base,
      split: {
        type: 'exact',
        shares: [
          { userId: 1, amount: '0' },
          { userId: 2, amount: '100' },
        ],
      },
    });
    assert.deepEqual(payload.participants, [
      { userId: 1, amount: '10000' },
      { userId: 2, amount: '-10000' },
    ]);
  });

  it('validates zero shares like any other amount', () => {
    for (const zero of ['', '0.000']) {
      assert.throws(
        () =>
          planExpense({
            ...base,
            split: {
              type: 'exact',
              shares: [
                { userId: 1, amount: zero },
                { userId: 2, amount: '100' },
              ],
            },
          }),
        /Invalid amount|decimal digits/,
      );
    }
  });

  it('needs someone other than the payer with a share above zero', () => {
    assert.throws(
      () => planExpense({ ...base, amount: '0.01', split: { type: 'equal', userIds: [1, 2] } }),
      /someone else with a share above zero/,
    );
    assert.throws(
      () =>
        planExpense({
          ...base,
          split: {
            type: 'exact',
            shares: [
              { userId: 1, amount: '100' },
              { userId: 2, amount: '0' },
            ],
          },
        }),
      /someone else with a share above zero/,
    );
    const { payload } = planExpense({
      ...base,
      amount: '0.01',
      split: { type: 'equal', userIds: [2, 1] },
    });
    assert.deepEqual(payload.participants, [
      { userId: 2, amount: '-1' },
      { userId: 1, amount: '1' },
    ]);
  });

  it('rejects exact shares that do not add up', () => {
    assert.throws(
      () =>
        planExpense({
          ...base,
          split: {
            type: 'exact',
            shares: [
              { userId: 1, amount: '30' },
              { userId: 2, amount: '60' },
            ],
          },
        }),
      /add up to 90.00 BRL, but the expense is 100.00 BRL/,
    );
  });

  it('rejects duplicates, empty splits and solo expenses', () => {
    assert.throws(
      () => planExpense({ ...base, split: { type: 'equal', userIds: [1, 1] } }),
      /only appear once/,
    );
    assert.throws(
      () => planExpense({ ...base, split: { type: 'equal', userIds: [] } }),
      /at least one/,
    );
    assert.throws(
      () => planExpense({ ...base, split: { type: 'equal', userIds: [1] } }),
      /at least two people/,
    );
    assert.throws(() => planExpense({ ...base, name: '  ' }), /needs a name/);
  });

  it('never includes an expenseId, so it can only create', () => {
    assert.equal('expenseId' in planExpense(base).payload, false);
  });

  it('normalises dates and keeps an optional note', () => {
    const { payload } = planExpense({
      ...base,
      expenseDate: '2026-12-30',
      note: ' Pão de Açúcar ',
    });
    assert.equal(payload.expenseDate, new Date(2026, 11, 30, 12).toISOString());
    assert.equal(payload.initialComment, 'Pão de Açúcar');
    assert.throws(() => planExpense({ ...base, expenseDate: 'yesterday' }), /Invalid expense date/);
  });

  it('keeps timestamps with an offset and rejects impossible or ambiguous dates', () => {
    assert.equal(
      planExpense({ ...base, expenseDate: '2026-12-30T18:00:00-03:00' }).payload.expenseDate,
      '2026-12-30T21:00:00.000Z',
    );
    assert.equal(
      planExpense({ ...base, expenseDate: '2028-02-29' }).payload.expenseDate,
      new Date(2028, 1, 29, 12).toISOString(),
    );
    for (const expenseDate of [
      '',
      '2026-02-30',
      '2026-02-29',
      '2026-13-01',
      '2026-02-30T12:00:00Z',
      '2026-12-30T18:00:00',
      'March 3 2026',
    ]) {
      assert.throws(
        () => planExpense({ ...base, expenseDate }),
        /Invalid expense date/,
        expenseDate,
      );
    }
  });

  it('rejects totals above the API limit before any request', () => {
    assert.throws(
      () => planExpense({ ...base, amount: '92233720368547758.08' }),
      /too large for SplitPro/,
    );
    assert.equal(
      planExpense({ ...base, amount: '92233720368547758.07' }).payload.amount,
      '9223372036854775807',
    );
  });
});
