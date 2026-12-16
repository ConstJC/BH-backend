import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  AddonChargeBasis,
  CostSplitMode,
  MeterKind,
  ReadingKind,
} from '../../generated/prisma/client';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Up to 4 decimals, sent as a string so no precision is lost in transit. */
const QUANTITY = /^\d{1,8}(\.\d{1,4})?$/;
const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export class CreateMeterDto {
  @IsString() @IsNotEmpty() addonCatalogId!: string;
  @IsEnum(MeterKind) kind!: MeterKind;
  @IsOptional() @IsString() unitId?: string;
  @IsString() @IsNotEmpty() @MaxLength(80) label!: string;
  @IsOptional() @IsString() @MaxLength(80) serialNumber?: string;
  @IsOptional() @Matches(QUANTITY) multiplier?: string;
  @Matches(DATE) installedAt!: string;
  /** Dial value on installation; recorded as the INITIAL reading. */
  @IsOptional() @Matches(QUANTITY) initialReading?: string;
}

export class UpdateMeterDto {
  @IsInt() version!: number;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) label?: string;
  @IsOptional() @IsString() @MaxLength(80) serialNumber?: string;
}

export class CreateReadingDto {
  @Matches(DATE) readingDate!: string;
  @Matches(QUANTITY) currentReading!: string;
  @IsOptional() @IsEnum(ReadingKind) kind?: ReadingKind;
  @IsOptional() @IsString() photoKey?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class ReplaceMeterDto {
  @Matches(DATE) date!: string;
  @Matches(QUANTITY) finalReading!: string;
  @IsOptional() @IsString() finalPhotoKey?: string;
  @IsString() @IsNotEmpty() @MaxLength(80) label!: string;
  @IsOptional() @IsString() @MaxLength(80) serialNumber?: string;
  @Matches(QUANTITY) initialReading!: string;
  @IsOptional() @Matches(QUANTITY) multiplier?: string;
}

export class VoidDto {
  @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

export class WorklistQueryDto {
  @IsString() @IsNotEmpty() propertyId!: string;
  @IsOptional() @IsString() accountId?: string;
}

export class CreateAccountDto {
  @IsString() @IsNotEmpty() addonCatalogId!: string;
  @IsString() @IsNotEmpty() @MaxLength(80) name!: string;
  /** Only TARIFF until provider bills are built (U3). */
  @IsOptional() @IsIn(['TARIFF']) pricingMode?: 'TARIFF';
  @Matches(QUANTITY) tariffRate!: string;
  @IsOptional()
  @IsIn(['DEPOSIT_DEDUCTION', 'OWNER_ABSORBS'])
  departedSharePolicy?: 'DEPOSIT_DEDUCTION' | 'OWNER_ABSORBS';
  @IsOptional() @Matches(MONEY) departedAbsorbBelow?: string;
  @IsOptional() @IsBoolean() autoFinalize?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(31) readingDayOfMonth?: number;
}

export class UpdateAccountDto {
  @IsInt() version!: number;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @Matches(QUANTITY) tariffRate?: string;
  @IsOptional()
  @IsIn(['DEPOSIT_DEDUCTION', 'OWNER_ABSORBS'])
  departedSharePolicy?: 'DEPOSIT_DEDUCTION' | 'OWNER_ABSORBS';
  @IsOptional() @Matches(MONEY) departedAbsorbBelow?: string;
  @IsOptional() @IsBoolean() autoFinalize?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(31) readingDayOfMonth?: number;
}

export class MemberDto {
  @IsString() @IsNotEmpty() unitId!: string;
  @IsIn(['METERED', 'INCLUDED']) role!: 'METERED' | 'INCLUDED';
  @IsOptional() @IsEnum(CostSplitMode) costSplitMode?: CostSplitMode;
}

export class SetMembersDto {
  @Matches(DATE) effectiveFrom!: string;
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => MemberDto)
  members!: MemberDto[];
}

export class ComputeRunDto {
  /** Include readings up to this date. Defaults to today. */
  @IsOptional() @Matches(DATE) upTo?: string;
}

export class SetOccupantCountDto {
  @IsInt() @Min(1) @Max(100) occupantCount!: number;
  @Matches(DATE) effectiveFrom!: string;
}

export class CreateUnitAddonDto {
  @IsString() @IsNotEmpty() addonCatalogId!: string;
  @IsOptional() @Matches(QUANTITY) rate?: string;
  @IsOptional() @IsEnum(AddonChargeBasis) chargeBasis?: AddonChargeBasis;
  @IsOptional() @IsEnum(CostSplitMode) costSplitMode?: CostSplitMode;
  @IsOptional() @IsString() unitSlotId?: string;
  @IsOptional() @IsBoolean() isIncluded?: boolean;
  @Matches(DATE) effectiveFrom!: string;
}

export class EndUnitAddonDto {
  @Matches(DATE) effectiveUntil!: string;
}
