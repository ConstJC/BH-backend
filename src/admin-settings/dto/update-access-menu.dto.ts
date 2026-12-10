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

/** `code` is immutable and archive state has its own endpoints. */
export class UpdateAccessMenuDto {
  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @IsNotEmpty()
  @MaxLength(100)
  label?: string;

  @IsOptional()
  @IsIn(['SYSTEM_ADMIN', 'LANDLORD', 'BOTH'])
  scope?: 'SYSTEM_ADMIN' | 'LANDLORD' | 'BOTH';

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @Matches(/^\//, { message: 'routePattern must start with "/"' })
  @MaxLength(200)
  routePattern?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => String(value).trim())
  @MaxLength(50)
  iconKey?: string;

  @IsOptional()
  @IsBoolean()
  isVisible?: boolean;
}
