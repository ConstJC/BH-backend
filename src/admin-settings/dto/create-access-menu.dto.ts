import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Max,
  Min,
} from 'class-validator';

export class CreateAccessMenuDto {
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
  label!: string;

  @IsIn(['SYSTEM_ADMIN', 'LANDLORD', 'BOTH'])
  scope!: 'SYSTEM_ADMIN' | 'LANDLORD' | 'BOTH';

  @IsString()
  @Transform(({ value }) => String(value).trim())
  @Matches(/^\//, { message: 'routePattern must start with "/"' })
  @MaxLength(200)
  routePattern!: string;

  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder!: number;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @MaxLength(50)
  iconKey?: string;

  @IsOptional()
  @IsBoolean()
  isVisible?: boolean;
}
