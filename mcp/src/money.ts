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
 * Converts a positive decimal string ("42.5") into the smallest currency unit
 * SplitPro stores (4250n for BRL). Amounts are strings, not JSON numbers,
 * because a JSON number has already been rounded to a double before it gets
 * here. More decimals than the currency has are rejected instead of being
 * rounded silently. With `allowZero`, a well-formed zero ("0", "0.00") is
 * accepted; everything else is validated the same way.
 */
export const toMinorUnits = (
  amount: string,
  currency: string,
  { allowZero = false }: { allowZero?: boolean } = {},
): bigint => {
  const digits = getDecimalDigits(currency);
  const text = amount.trim();
  const match = DECIMAL_PATTERN.exec(text);

  if (!match?.groups) {
    throw new Error(`Invalid amount "${text}". Use a positive number such as 42.50.`);
  }

  const fraction = match.groups.fraction ?? '';
  if (fraction.length > digits) {
    throw new Error(`${currency} has ${digits} decimal digits, but the amount "${text}" has more.`);
  }

  const minor = BigInt(`${match.groups.whole}${fraction.padEnd(digits, '0')}`);
  if (0n === minor && !allowZero) {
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
