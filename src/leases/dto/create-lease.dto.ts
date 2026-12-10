import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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

export class CreateLeaseDto {
  @ApiProperty()
  @IsString()
  tenantId: string;

  @ApiProperty()
  @IsString()
  unitId: string;

  @ApiPropertyOptional({
    description:
      'Required when the unit is SLOTTED, forbidden when it is WHOLE. Enforced ' +
      'by a database trigger as well as here.',
  })
  @IsOptional()
  @IsString()
  unitSlotId?: string;

  @ApiProperty({ enum: LeaseType })
  @IsEnum(LeaseType)
  leaseType: LeaseType;

  @ApiProperty({ example: '2026-10-01' })
  @IsDateString()
  startDate: string;

  @ApiPropertyOptional({
    example: '2027-09-30',
    description:
      'Drives the EXPIRED transition. Without it a lease never ends.',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Defaults to startDate.' })
  @IsOptional()
  @IsDateString()
  moveInDate?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 31,
    description:
      'If the month is shorter, billing falls on its last day. Defaults to the ' +
      "organization's billing day.",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  @Type(() => Number)
  billingDay?: number;

  @ApiPropertyOptional({
    description:
      'Days after the cycle opens before a DRAFT invoice auto-issues.',
  })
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
    description:
      'Opening rent. Defaults to the slot rent, or the unit rent. Live rent is ' +
      'always read from the rent schedule after activation.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  rentAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  securityDeposit?: number;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(12)
  @Type(() => Number)
  advanceMonths?: number;

  @ApiPropertyOptional({ enum: LateFeeType })
  @IsOptional()
  @IsEnum(LateFeeType)
  lateFeeType?: LateFeeType;

  @ApiPropertyOptional({
    description: 'A flat amount, or a percentage of the overdue balance.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  lateFeeValue?: number;
}
