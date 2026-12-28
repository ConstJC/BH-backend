import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
} from 'class-validator';

export class InviteMemberDto {
  @ApiProperty({ example: 'staff@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'STAFF', enum: ['OWNER', 'ADMIN', 'STAFF'] })
  @IsString()
  @IsIn(['OWNER', 'ADMIN', 'STAFF'])
  roleCode: string;

  @ApiPropertyOptional({
    description:
      'STAFF only. true = every property. Required for STAFF unless propertyIds is given.',
  })
  @IsOptional()
  @IsBoolean()
  hasAllProperties?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: 'STAFF only. Restrict this member to these properties.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  propertyIds?: string[];
}
