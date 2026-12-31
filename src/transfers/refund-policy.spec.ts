import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { computeRefundAmountMinor } from './refund-policy';

describe('computeRefundAmountMinor', () => {
  const base = {
    currency: 'USD',
    originalAmountMinor: 10_000n,
    alreadyRefundedMinor: 0n,
  };

  it('refunds the remainder when no amount is given', () => {
    expect(computeRefundAmountMinor({ ...base, requestedAmount: undefined })).toBe(10_000n);
    expect(
      computeRefundAmountMinor({ ...base, requestedAmount: undefined, alreadyRefundedMinor: 4_000n }),
    ).toBe(6_000n);
  });

  it('refunds an explicit partial amount', () => {
    expect(computeRefundAmountMinor({ ...base, requestedAmount: '25.00' })).toBe(2_500n);
  });

  it('refuses to refund more than is left', () => {
    expect(() =>
      computeRefundAmountMinor({ ...base, requestedAmount: '100.01', alreadyRefundedMinor: 0n }),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      computeRefundAmountMinor({ ...base, requestedAmount: '60.00', alreadyRefundedMinor: 5_000n }),
    ).toThrow(UnprocessableEntityException);
  });

  it('refuses to refund an already fully refunded transaction', () => {
    expect(() =>
      computeRefundAmountMinor({ ...base, requestedAmount: undefined, alreadyRefundedMinor: 10_000n }),
    ).toThrow(ConflictException);
    expect(() =>
      computeRefundAmountMinor({ ...base, requestedAmount: '1.00', alreadyRefundedMinor: 10_000n }),
    ).toThrow(ConflictException);
  });

  it('rejects an invalid amount string', () => {
    expect(() => computeRefundAmountMinor({ ...base, requestedAmount: '1.234' })).toThrow(
      /at most 2 decimal places/,
    );
  });
});
