import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Closing takes no deposit disposition: by this point the deposit ledger must
 * already resolve to zero, and the endpoint returns 422 with the outstanding
 * balance if it does not. v2.1 accepted a disposition here and discarded it.
 */
export class CloseLeaseDto {
  @ApiPropertyOptional({
    description: 'Optional note recorded on the audit trail.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}
