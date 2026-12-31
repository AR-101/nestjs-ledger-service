import { BadRequestException } from '@nestjs/common';
import { InvalidAmountError, parseAmountToMinor } from './money';

/** Same as parseAmountToMinor, but a bad amount becomes a 400 instead of an unhandled error. */
export function parseAmountOrThrow(amount: string, currency: string): bigint {
  try {
    return parseAmountToMinor(amount, currency);
  } catch (error) {
    if (error instanceof InvalidAmountError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
