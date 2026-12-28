import { Transform } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateSubscriptionPlanDto {
  @IsString()
  @Transform(({ value }) => String(value).trim())
  name!: string;

  @IsNumber()
  @Min(0)
  priceAmount!: number;

  /**
   * How often the plan is billed. Chosen when the plan is created and fixed
   * afterwards: subscribers' price and term are set by it. Monthly if omitted.
   */
  @IsOptional()
  @IsIn(['MONTHLY', 'ANNUAL'])
  billingInterval?: 'MONTHLY' | 'ANNUAL';

  @IsInt()
  @Min(0)
  maxUnits!: number;

  @IsInt()
  @Min(0)
  maxProperties!: number;

  @IsInt()
  @Min(0)
  maxUnitsPerProperty!: number;

  @IsInt()
  @Min(0)
  maxTenants!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  maxMembers?: number;

  /** The original price, shown crossed out next to the price. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  compareAtAmount?: number | null;

  /** Free trial length in days; 0 means the plan offers no trial. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  trialDays?: number;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  tagline?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  highlightLabel?: string | null;

  /** Shown on the pricing page. Hidden plans are assigned by an admin. */
  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  /** Lower comes first. A new plan goes to the end when this is left out. */
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  menuCodes!: string[];

  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  permissionCodes!: string[];
}
