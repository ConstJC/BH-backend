import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class UnitSlotInputDto {
  @ApiProperty({ example: 'Bed 3 (lower, corner)' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  slotLabel: string;

  @ApiPropertyOptional({
    example: 3300,
    description:
      "Null inherits the unit's rent. Lets a window bed price above a corner bed.",
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  monthlyRent?: number;

  @ApiPropertyOptional({
    description: 'A single vacant bed can be listed publicly on its own.',
  })
  @IsOptional()
  @IsBoolean()
  isListedPublicly?: boolean;
}

export class CreateUnitSlotsDto {
  @ApiProperty({ type: [UnitSlotInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => UnitSlotInputDto)
  slots: UnitSlotInputDto[];
}
