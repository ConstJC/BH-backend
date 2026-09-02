import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class InspectionItemDto {
  @ApiProperty({ example: 'Bedroom' })
  @IsString()
  area: string;

  @ApiProperty({ example: 'DAMAGED', description: 'GOOD | FAIR | DAMAGED' })
  @IsString()
  condition: string;

  @ApiPropertyOptional({ example: 'Wall scuffed and marked' })
  @IsOptional()
  @IsString()
  damageNote?: string;

  @ApiProperty({
    example: 2500,
    description:
      'What the landlord proposes to deduct for this item. Recording it does not ' +
      'move money — each deduction is an explicit deposit ledger entry.',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  proposedDeduction: number;
}

export class RecordInspectionDto {
  @ApiPropertyOptional({ description: 'Defaults to now.' })
  @IsOptional()
  @IsDateString()
  inspectedAt?: string;

  @ApiProperty({ type: [InspectionItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => InspectionItemDto)
  items: InspectionItemDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photoUrls?: string[];
}
