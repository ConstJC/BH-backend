import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const REPORT_KINDS = ['income', 'occupancy', 'receivables'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export class ReportQueryDto {
  @ApiPropertyOptional({
    description:
      'How many calendar months of income to show, ending this month.',
    minimum: 1,
    maximum: 24,
    default: 6,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  months?: number;
}

export class ReportExportQueryDto extends ReportQueryDto {
  @ApiPropertyOptional({ enum: REPORT_KINDS, default: 'income' })
  @IsOptional()
  @IsIn(REPORT_KINDS)
  report?: ReportKind;
}
