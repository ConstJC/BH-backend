import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { OrgSuspensionReason } from '../../generated/prisma/client';

export class AdminUpdatePropertyGroupDto {
  @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status?: 'ACTIVE' | 'SUSPENDED';

  @IsOptional()
  @IsEnum(OrgSuspensionReason)
  suspensionReason?: OrgSuspensionReason;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  suspensionNote?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @Length(2, 120)
  groupName?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim().toUpperCase())
  @Length(3, 3)
  currencyCode?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @Length(2, 120)
  timezone?: string;
}
