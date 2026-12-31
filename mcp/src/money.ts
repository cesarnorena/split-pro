import { CURRENCY_DECIMAL_DIGITS } from './currencies.generated.ts';

/** Number of decimal digits SplitPro uses for `currency`, e.g. 2 for BRL. */
export const getDecimalDigits = (currency: string): number => {
  const digits = CURRENCY_DECIMAL_DIGITS[currency];
  if (undefined === digits) {
    throw new Error(`Unknown currency "${currency}". Use a 3-letter code SplitPro supports.`);
  }
  return digits;
};

const DECIMAL_PATTERN = /^(?<whole>\d+)(?:\.(?<fraction>\d*))?$/;

/**
 * Converts a positive decimal amount ("42.5", 42.5) into the smallest currency
 * unit SplitPro stores (4250n for BRL). Parsing works on the string form, so
 * no floating point rounding is involved. More decimals than the currency has
 * are rejected instead of being rounded silently.
 */
export const toMinorUnits = (amount: string | number, currency: string): bigint => {
  const digits = getDecimalDigits(currency);
  const text = ('number' === typeof amount ? amount.toString() : amount).trim();
  const match = DECIMAL_PATTERN.exec(text);

  if (!match?.groups) {
    throw new Error(`Invalid amount "${text}". Use a positive number such as 42.50.`);
  }

  const fraction = match.groups.fraction ?? '';
  if (fraction.length > digits) {
    throw new Error(`${currency} has ${digits} decimal digits, but the amount "${text}" has more.`);
  }

  const minor = BigInt(`${match.groups.whole}${fraction.padEnd(digits, '0')}`);
  if (0n === minor) {
    throw new Error('The amount must be greater than zero.');
  }
  return minor;
};

/** Formats an amount in the smallest unit back to a decimal string, e.g. 4250n → "42.50". */
export const fromMinorUnits = (minor: bigint, currency: string): string => {
  const digits = getDecimalDigits(currency);
  const sign = 0n > minor ? '-' : '';
  const text = (0n > minor ? -minor : minor).toString().padStart(digits + 1, '0');

  if (0 === digits) {
    return `${sign}${text}`;
  }
  return `${sign}${text.slice(0, -digits)}.${text.slice(-digits)}`;
};
