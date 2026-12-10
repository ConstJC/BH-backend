import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  AddonBillingType,
  AddonFrequency,
} from '../../generated/prisma/client';

export class CreateAddonCatalogDto {
  @ApiProperty({ example: 'Electricity' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @ApiProperty({
    example: 'utility',
    description: 'Free text grouping — utility, amenity, service.',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  category: string;

  @ApiProperty({
    enum: AddonBillingType,
    description:
      'FIXED_AMENITY bills a set amount, FLAT_FEE a recurring charge, METERED ' +
      'a rate against a reading. Only METERED takes a unit of measure.',
  })
  @IsEnum(AddonBillingType)
  billingType: AddonBillingType;

  @ApiPropertyOptional({ enum: AddonFrequency })
  @IsOptional()
  @IsEnum(AddonFrequency)
  billingFrequency?: AddonFrequency;

  @ApiPropertyOptional({ example: 'kWh', description: 'METERED only.' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  unitOfMeasure?: string;

  @ApiPropertyOptional({
    description:
      'Rate per unit for METERED, or the amount for the other two. Four decimal ' +
      'places, because a per-kWh rate is not a peso amount.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Type(() => Number)
  defaultRate?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
