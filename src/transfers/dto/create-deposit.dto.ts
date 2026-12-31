import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateDepositDto {
  /** Decimal string in the account currency, e.g. "250.00". */
  @IsString()
  @MaxLength(24)
  amount!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}
