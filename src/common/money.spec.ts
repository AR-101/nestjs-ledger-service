import {
  InvalidAmountError,
  currencyExponent,
  formatMinor,
  isSupportedCurrency,
  parseAmountToMinor,
} from './money';

describe('money', () => {
  describe('parseAmountToMinor', () => {
    it('converts whole and fractional amounts to minor units', () => {
      expect(parseAmountToMinor('10', 'USD')).toBe(1000n);
      expect(parseAmountToMinor('10.5', 'USD')).toBe(1050n);
      expect(parseAmountToMinor('10.50', 'USD')).toBe(1050n);
      expect(parseAmountToMinor('0.01', 'USD')).toBe(1n);
      expect(parseAmountToMinor(' 42.99 ', 'USD')).toBe(4299n);
    });

    it('handles zero-decimal currencies', () => {
      expect(parseAmountToMinor('500', 'JPY')).toBe(500n);
      expect(() => parseAmountToMinor('500.5', 'JPY')).toThrow(InvalidAmountError);
    });

    it('rejects more decimal places than the currency has', () => {
      expect(() => parseAmountToMinor('10.999', 'USD')).toThrow(/at most 2 decimal places/);
    });

    it('rejects zero, negatives, exponents and junk', () => {
      expect(() => parseAmountToMinor('0', 'USD')).toThrow(/greater than zero/);
      expect(() => parseAmountToMinor('0.00', 'USD')).toThrow(/greater than zero/);
      expect(() => parseAmountToMinor('-5.00', 'USD')).toThrow(InvalidAmountError);
      expect(() => parseAmountToMinor('1e3', 'USD')).toThrow(InvalidAmountError);
      expect(() => parseAmountToMinor('12,50', 'USD')).toThrow(InvalidAmountError);
      expect(() => parseAmountToMinor('', 'USD')).toThrow(InvalidAmountError);
      expect(() => parseAmountToMinor('abc', 'USD')).toThrow(InvalidAmountError);
    });

    it('rejects unsupported currencies', () => {
      expect(() => parseAmountToMinor('10.00', 'XYZ')).toThrow(/Unsupported currency/);
    });

    it('rejects amounts above the service limit', () => {
      expect(() => parseAmountToMinor('99999999999.00', 'USD')).toThrow(/larger than this service accepts/);
    });
  });

  describe('formatMinor', () => {
    it('renders minor units as a decimal string', () => {
      expect(formatMinor(1234n, 'USD')).toBe('12.34');
      expect(formatMinor(5n, 'USD')).toBe('0.05');
      expect(formatMinor(0n, 'USD')).toBe('0.00');
      expect(formatMinor(-250n, 'USD')).toBe('-2.50');
      expect(formatMinor(500n, 'JPY')).toBe('500');
    });

    it('round-trips with parseAmountToMinor', () => {
      for (const amount of ['0.01', '1.00', '99.99', '1234.56']) {
        expect(formatMinor(parseAmountToMinor(amount, 'USD'), 'USD')).toBe(amount);
      }
    });
  });

  it('knows which currencies are supported', () => {
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('usd')).toBe(false);
    expect(currencyExponent('EUR')).toBe(2);
  });
});
