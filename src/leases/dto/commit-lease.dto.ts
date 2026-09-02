import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

export class CommitLeaseDto {
  @ApiPropertyOptional({ description: 'Defaults to today.' })
  @IsOptional()
  @IsDateString()
  committedAt?: string;

  @ApiPropertyOptional({
    description:
      'Due date for the deposit and advance invoice. Defaults to the commit date.',
  })
  @IsOptional()
  @IsDateString()
  dueDate?: string;
}
