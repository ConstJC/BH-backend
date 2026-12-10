import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DepositEntryType } from '../../generated/prisma/client';

export class AddDepositEntryDto {
  @ApiProperty({ enum: DepositEntryType, example: 'DEDUCTION' })
  @IsEnum(DepositEntryType)
  entryType: DepositEntryType;

  @ApiProperty({
    example: 2500,
    description:
      'Positive magnitude. The sign is derived from entryType, so a deduction ' +
      'cannot be booked as a collection by mistake.',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Type(() => Number)
  amount: number;

  @ApiProperty({
    example: 'Repainting of bedroom wall — see move-out inspection',
    description:
      'Required on every entry; a deduction without a reason is indefensible.',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @ApiPropertyOptional({
    description:
      'Evidence photo. Strongly recommended for a deduction — disputes turn on it.',
  })
  @IsOptional()
  @IsString()
  evidenceUrl?: string;

  @ApiPropertyOptional({
    description: 'Required for APPLIED_TO_RENT: the invoice settled.',
  })
  @IsOptional()
  @IsString()
  relatedInvoiceId?: string;

  @ApiPropertyOptional({
    description: 'Required for CARRIED_FORWARD: the successor lease.',
  })
  @IsOptional()
  @IsString()
  relatedLeaseId?: string;
}
