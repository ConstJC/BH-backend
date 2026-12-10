import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsNumber,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class AddRentScheduleDto {
  @ApiProperty({ example: 12500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  rentAmount: number;

  @ApiProperty({
    example: '2027-03-01',
    description:
      'The new rent takes effect on this date. The current row is closed off ' +
      'the day before, so invoices already issued at the old rent stay correct.',
  })
  @IsDateString()
  effectiveFrom: string;

  @ApiProperty({ example: 'Annual escalation' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}
