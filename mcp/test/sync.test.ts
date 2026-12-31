import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CATEGORIES } from '../../src/lib/category.ts';
import { CURRENCIES } from '../../src/lib/currency.ts';
import { EXPENSE_CATEGORIES } from '../src/categories.ts';
import { CURRENCY_DECIMAL_DIGITS } from '../src/currencies.generated.ts';

/**
 * The MCP server keeps small copies of app constants so it has no runtime
 * dependency on the Next.js app. These tests read the app's own files and fail
 * when the copies drift (fix with `npm run gen:currencies` or by editing
 * `src/categories.ts`).
 */
describe('copies of app constants', () => {
  it('has the same currency decimal digits as the app', () => {
    const app = Object.fromEntries(
      Object.values(CURRENCIES).map(({ code, decimalDigits }) => [code, decimalDigits]),
    );
    assert.deepEqual({ ...CURRENCY_DECIMAL_DIGITS }, app);
  });

  it('has the same expense categories as the app', () => {
    const app = Object.entries(CATEGORIES).flatMap(([section, items]) => [
      section,
      ...items.filter((item) => 'other' !== item),
    ]);
    assert.deepEqual([...EXPENSE_CATEGORIES].sort(), [...app].sort());
  });
});
