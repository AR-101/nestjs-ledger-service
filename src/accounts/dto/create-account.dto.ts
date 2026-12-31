import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { CURRENCY_EXPONENTS } from '../../common/money';

export class CreateAccountDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsIn(Object.keys(CURRENCY_EXPONENTS))
  currency!: string;
}
