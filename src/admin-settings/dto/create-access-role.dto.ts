import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/** `isSystem` is deliberately absent: system roles come from the seed only. */
export class CreateAccessRoleDto {
  @IsString()
  @Transform(({ value }) => String(value).trim().toUpperCase())
  @Matches(/^[A-Z][A-Z0-9_]{1,63}$/, {
    message: 'code must be UPPER_SNAKE_CASE, 2-64 characters',
  })
  code!: string;

  @IsString()
  @Transform(({ value }) => String(value).trim())
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsIn(['SYSTEM_ADMIN', 'LANDLORD', 'BOTH'])
  scope!: 'SYSTEM_ADMIN' | 'LANDLORD' | 'BOTH';

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @MaxLength(500)
  description?: string;
}
