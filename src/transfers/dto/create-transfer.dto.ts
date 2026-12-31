import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateTransferDto {
  @IsUUID()
  fromAccountId!: string;

  @IsUUID()
  toAccountId!: string;

  /** Decimal string in the account currency, e.g. "125.00". */
  @IsString()
  @MaxLength(24)
  amount!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}
