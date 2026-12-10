import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  LateFeeType,
  LeaseType,
  ProrationMethod,
} from '../../generated/prisma/client';

/**
 * A DRAFT is freely editable. Once committed, only dates, grace and late-fee
 * terms are mutable — a rent change goes through POST /leases/:id/rent-schedule
 * so history survives.
 */
export class UpdateLeaseDto {
  @ApiPropertyOptional({ description: 'DRAFT only.' })
  @IsOptional()
  @IsString()
  tenantId?: string;

  @ApiPropertyOptional({ description: 'DRAFT only.' })
  @IsOptional()
  @IsString()
  unitId?: string;

  @ApiPropertyOptional({ description: 'DRAFT only. Null to clear.' })
  @IsOptional()
  @IsString()
  unitSlotId?: string | null;

  @ApiPropertyOptional({ enum: LeaseType })
  @IsOptional()
  @IsEnum(LeaseType)
  leaseType?: LeaseType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Null to clear.' })
  @IsOptional()
  @IsDateString()
  endDate?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  moveInDate?: string;

  @ApiPropertyOptional({ description: 'Null to clear.' })
  @IsOptional()
  @IsDateString()
  moveOutDate?: string | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 31 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  @Type(() => Number)
  billingDay?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(28)
  @Type(() => Number)
  billingCutoffDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  @Type(() => Number)
  gracePeriodDays?: number;

  @ApiPropertyOptional({ enum: ProrationMethod })
  @IsOptional()
  @IsEnum(ProrationMethod)
  prorationMethod?: ProrationMethod;

  @ApiPropertyOptional({
    description: 'DRAFT only — otherwise use the rent schedule.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  rentAmount?: number;

  @ApiPropertyOptional({ description: 'DRAFT only.' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  securityDeposit?: number;

  @ApiPropertyOptional({ description: 'DRAFT only.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  @Type(() => Number)
  advanceMonths?: number;

  @ApiPropertyOptional({ enum: LateFeeType, description: 'Null to clear.' })
  @IsOptional()
  @IsEnum(LateFeeType)
  lateFeeType?: LateFeeType | null;

  @ApiPropertyOptional({ description: 'Null to clear.' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  lateFeeValue?: number | null;
}
