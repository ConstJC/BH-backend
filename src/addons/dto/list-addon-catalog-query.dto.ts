import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBooleanString, IsEnum, IsOptional, IsString } from 'class-validator';
import { AddonBillingType } from '../../generated/prisma/client';
import { PaginationDto } from '../../common/dto/pagination.dto';

/**
 * Extends PaginationDto rather than intersecting it: `@Query() q: A & B` gives
 * Nest no metatype to validate against, so the filters silently vanish.
 */
export class ListAddonCatalogQueryDto extends PaginationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ enum: AddonBillingType })
  @IsOptional()
  @IsEnum(AddonBillingType)
  billingType?: AddonBillingType;

  @ApiPropertyOptional({
    description:
      'Defaults to active only. Pass false to include retired entries.',
  })
  @IsOptional()
  @IsBooleanString()
  isActive?: string;
}
