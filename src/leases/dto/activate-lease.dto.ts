import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

export class ActivateLeaseDto {
  @ApiPropertyOptional({
    description:
      'The day the tenant actually moved in. Defaults to today, and moves ' +
      'moveInDate with it so proration and the rent schedule agree.',
  })
  @IsOptional()
  @IsDateString()
  activatedOn?: string;
}
