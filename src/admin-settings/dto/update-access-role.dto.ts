import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** `code` is immutable and archive state has its own endpoints. */
export class UpdateAccessRoleDto {
  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsIn(['SYSTEM_ADMIN', 'LANDLORD', 'BOTH'])
  scope?: 'SYSTEM_ADMIN' | 'LANDLORD' | 'BOTH';

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @MaxLength(500)
  description?: string;
}
