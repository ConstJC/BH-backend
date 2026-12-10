import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { TerminationReason } from '../../generated/prisma/client';

export class TerminateLeaseDto {
  @ApiProperty({
    enum: TerminationReason,
    description:
      'Why the lease ended early. Recording it is what makes eviction records ' +
      'and early-exit fees expressible at all.',
  })
  @IsEnum(TerminationReason)
  terminationReason: TerminationReason;

  @ApiProperty({
    example: '2026-06-15',
    description:
      'The last day of occupancy. The final period is prorated to it.',
  })
  @IsDateString()
  effectiveDate: string;

  @ApiPropertyOptional({
    description: 'Added to the final invoice as a TERMINATION_FEE line.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  terminationFee?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}
