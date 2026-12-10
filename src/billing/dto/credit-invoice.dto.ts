import { ApiProperty } from '@nestjs/swagger';
import {
  IsNumber,
  IsPositive,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreditInvoiceDto {
  @ApiProperty({ example: 500, description: 'Positive amount to credit back.' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Type(() => Number)
  amount: number;

  @ApiProperty({ example: 'Overbilled electricity — meter misread' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
