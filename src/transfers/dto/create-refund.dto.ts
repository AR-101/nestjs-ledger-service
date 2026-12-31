import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateRefundDto {
  /** Decimal string. Omit to refund whatever is still refundable. */
  @IsOptional()
  @IsString()
  @MaxLength(24)
  amount?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}
