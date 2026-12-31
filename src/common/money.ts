/**
 * Money is handled as an integer number of minor units (cents, pence, ...).
 * Floats are never used for amounts: 0.1 + 0.2 is not 0.3 and a ledger cannot absorb that.
 */

/** Minor units per major unit, by ISO 4217 code. Anything not listed is rejected. */
export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  LKR: 2,
  AUD: 2,
  CAD: 2,
  SGD: 2,
  AED: 2,
  INR: 2,
  JPY: 0,
};

/** Largest amount this service will accept, in minor units (10 billion major units). */
export const MAX_AMOUNT_MINOR = 1_000_000_000_000n;

export class InvalidAmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAmountError';
  }
}

export function isSupportedCurrency(currency: string): boolean {
  return Object.prototype.hasOwnProperty.call(CURRENCY_EXPONENTS, currency);
}

export function currencyExponent(currency: string): number {
  const exponent = CURRENCY_EXPONENTS[currency];
  if (exponent === undefined) {
    throw new InvalidAmountError(`Unsupported currency ${currency}`);
  }
  return exponent;
}

/**
 * Parses a decimal amount such as "12.34" into minor units (1234n).
 * Rejects negatives, zero, more decimal places than the currency allows, and anything that is not
 * a plain decimal number.
 */
export function parseAmountToMinor(amount: string, currency: string): bigint {
  const exponent = currencyExponent(currency);
  const trimmed = String(amount).trim();

  const pattern = exponent === 0 ? /^\d{1,13}$/ : new RegExp(`^\\d{1,13}(\\.\\d{1,${exponent}})?$`);
  if (!pattern.test(trimmed)) {
    throw new InvalidAmountError(
      exponent === 0
        ? `Amount must be a whole number of ${currency} (no decimal places)`
        : `Amount must be a positive decimal with at most ${exponent} decimal places`,
    );
  }

  const [whole, fraction = ''] = trimmed.split('.');
  const paddedFraction = fraction.padEnd(exponent, '0');
  const minor = BigInt(`${whole}${paddedFraction}`);

  if (minor <= 0n) {
    throw new InvalidAmountError('Amount must be greater than zero');
  }
  if (minor > MAX_AMOUNT_MINOR) {
    throw new InvalidAmountError('Amount is larger than this service accepts');
  }
  return minor;
}

/** Renders minor units back to a decimal string: 1234n in USD becomes "12.34". */
export function formatMinor(minor: bigint, currency: string): string {
  const exponent = currencyExponent(currency);
  const negative = minor < 0n;
  const absolute = negative ? -minor : minor;

  if (exponent === 0) {
    return `${negative ? '-' : ''}${absolute.toString()}`;
  }

  const digits = absolute.toString().padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const fraction = digits.slice(digits.length - exponent);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}
