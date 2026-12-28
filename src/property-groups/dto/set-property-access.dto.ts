import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
} from 'class-validator';

export class SetPropertyAccessDto {
  @ApiProperty({
    description:
      'true = every property in the organization. false = only propertyIds.',
  })
  @IsBoolean()
  hasAllProperties: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: 'Required (and non-empty) when hasAllProperties is false.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  propertyIds?: string[];
}
