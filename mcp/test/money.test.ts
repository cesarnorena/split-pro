import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fromMinorUnits, getDecimalDigits, toMinorUnits } from '../src/money.ts';

describe('toMinorUnits', () => {
  it('converts decimal strings without float rounding', () => {
    assert.equal(toMinorUnits('42.5', 'BRL'), 4250n);
    assert.equal(toMinorUnits('0.1', 'USD'), 10n);
    assert.equal(toMinorUnits('19.99', 'EUR'), 1999n);
    assert.equal(toMinorUnits('90071992547409.91', 'BRL'), 9007199254740991n);
    assert.equal(toMinorUnits('120000', 'COP'), 120000n * 10n ** BigInt(getDecimalDigits('COP')));
  });

  it('respects currencies without decimals', () => {
    assert.equal(getDecimalDigits('AMD'), 0);
    assert.equal(toMinorUnits('1500', 'AMD'), 1500n);
    assert.throws(() => toMinorUnits('1500.5', 'AMD'), /0 decimal digits/);
  });

  it('rejects more decimals than the currency has instead of rounding', () => {
    assert.throws(() => toMinorUnits('1.005', 'USD'), /2 decimal digits/);
  });

  it('rejects zero, negative and malformed amounts', () => {
    assert.throws(() => toMinorUnits('0', 'USD'), /greater than zero/);
    assert.throws(() => toMinorUnits('-5', 'USD'), /Invalid amount/);
    assert.throws(() => toMinorUnits('1,50', 'USD'), /Invalid amount/);
    assert.throws(() => toMinorUnits('abc', 'USD'), /Invalid amount/);
  });

  it('accepts a well-formed zero only with allowZero, and still validates it', () => {
    assert.equal(toMinorUnits('0', 'BRL', { allowZero: true }), 0n);
    assert.equal(toMinorUnits('0.00', 'BRL', { allowZero: true }), 0n);
    assert.throws(() => toMinorUnits('', 'BRL', { allowZero: true }), /Invalid amount/);
    assert.throws(() => toMinorUnits('0.000', 'BRL', { allowZero: true }), /2 decimal digits/);
  });

  it('rejects unknown currencies', () => {
    assert.throws(() => toMinorUnits('1', 'XYZ'), /Unknown currency/);
  });
});

describe('fromMinorUnits', () => {
  it('formats amounts back to decimals', () => {
    assert.equal(fromMinorUnits(4250n, 'BRL'), '42.50');
    assert.equal(fromMinorUnits(5n, 'USD'), '0.05');
    assert.equal(fromMinorUnits(-1999n, 'EUR'), '-19.99');
    assert.equal(fromMinorUnits(1500n, 'AMD'), '1500');
  });
});
