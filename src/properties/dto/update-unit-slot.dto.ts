import { ApiPropertyOptional } from '@nestjs/swagger';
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
import { SlotStatus } from '../../generated/prisma/client';

export class UpdateUnitSlotDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  slotLabel?: string;

  @ApiPropertyOptional({ description: "Null inherits the unit's rent." })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  monthlyRent?: number | null;

  @ApiPropertyOptional({
    enum: SlotStatus,
    description:
      'Only AVAILABLE and MAINTENANCE may be set. OCCUPIED and RESERVED are ' +
      'derived from the lease that holds the bed.',
  })
  @IsOptional()
  @IsEnum(SlotStatus)
  status?: SlotStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isListedPublicly?: boolean;
}
