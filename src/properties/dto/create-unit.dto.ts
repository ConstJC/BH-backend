import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsObject,
  MinLength,
  MaxLength,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';
import { OccupancyMode, UnitType } from '../../generated/prisma/client';

export class CreateUnitDto {
  @ApiProperty({ enum: UnitType, example: 'BEDROOM' })
  @IsEnum(UnitType)
  unitType: UnitType;

  @ApiProperty({ example: 'Room 101' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  unitName: string;

  @ApiProperty({ example: 5000 })
  @IsNumber()
  @Min(0)
  @Type(() => Number)
  monthlyRent: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  floorNumber?: number;

  @ApiPropertyOptional({ example: 2 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Type(() => Number)
  maxOccupants?: number;

  /**
   * WHOLE = one lease for the unit, no slots permitted.
   * SLOTTED = every lease must carry a bed slot, and `capacity` slots are
   * created with the unit. Enforced by a database trigger, not convention.
   */
  @ApiPropertyOptional({ enum: OccupancyMode, default: 'WHOLE' })
  @IsOptional()
  @IsEnum(OccupancyMode)
  occupancyMode?: OccupancyMode;

  @ApiPropertyOptional({
    example: 4,
    description:
      'Number of bed slots when occupancyMode is SLOTTED. Ignored for WHOLE units.',
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(64)
  @Type(() => Number)
  capacity?: number;

  @ApiPropertyOptional({ example: { furnished: true, sqm: 18 } })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}
