import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { InvoiceLineType } from '../../generated/prisma/client';

export class AddInvoiceLineDto {
  @ApiProperty({ enum: InvoiceLineType, example: 'ADJUSTMENT' })
  @IsEnum(InvoiceLineType)
  lineType: InvoiceLineType;

  @ApiProperty({
    example: 'Replacement door key',
    description:
      'Tenant-facing text — it appears on the invoice and the receipt.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  description: string;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Type(() => Number)
  quantity?: number;

  @ApiProperty({
    example: 250,
    description: 'Rate per unit, snapshotted on the line.',
  })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Type(() => Number)
  unitRate: number;

  @ApiPropertyOptional({
    description: "Set when the line's window differs from the invoice's.",
  })
  @IsOptional()
  @IsDateString()
  periodStart?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  periodEnd?: string;
}
