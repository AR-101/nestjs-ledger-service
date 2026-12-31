import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { parseAmountOrThrow } from '../common/parse-amount';

/**
 * Works out how much a refund should move.
 *
 * Rules:
 *  - a fully refunded transaction cannot be refunded again
 *  - a refund cannot exceed what is left of the original amount
 *  - omitting the amount refunds the remainder
 */
export function computeRefundAmountMinor(options: {
  requestedAmount: string | undefined;
  currency: string;
  originalAmountMinor: bigint;
  alreadyRefundedMinor: bigint;
}): bigint {
  const { requestedAmount, currency, originalAmountMinor, alreadyRefundedMinor } = options;

  if (alreadyRefundedMinor > originalAmountMinor) {
    throw new ConflictException('Refunded total is larger than the original transaction');
  }

  const remaining = originalAmountMinor - alreadyRefundedMinor;
  if (remaining <= 0n) {
    throw new ConflictException('This transaction has already been fully refunded');
  }

  if (requestedAmount === undefined) {
    return remaining;
  }

  const requested = parseAmountOrThrow(requestedAmount, currency);
  if (requested > remaining) {
    throw new UnprocessableEntityException(
      `Refund of ${requestedAmount} exceeds the remaining refundable amount`,
    );
  }
  return requested;
}
