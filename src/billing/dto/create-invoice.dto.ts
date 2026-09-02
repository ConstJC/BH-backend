import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString } from 'class-validator';

export class CreateInvoiceDto {
  @ApiProperty({ description: 'Lease to bill' })
  @IsString()
  leaseId: string;

  @ApiPropertyOptional({
    description:
      'Any date inside the period to bill. The period is resolved from the ' +
      "lease's billing day, so a re-run of the same period is idempotent. " +
      'Defaults to the current period.',
    example: '2026-09-01',
  })
  @IsOptional()
  @IsDateString()
  periodStart?: string;
}
