import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../../common/guards/org-scope.guard';
import { AllowedPropertyIds } from '../../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../../common/helpers/property-access.helper';
import { PlanAccessGuard } from '../../access-control/plan-access.guard';
import { RequirePaidFeature } from '../../access-control/decorators/require-paid-feature.decorator';
import { PERMISSION_CODES } from '../../access-control/constants/permission-codes';
import { OrgRoleGuard } from '../guards/org-role.guard';
import { OrgRoles } from '../decorators/org-roles.decorator';
import { ReportsService } from './reports.service';
import { ReportExportQueryDto, ReportQueryDto } from './report-query.dto';

/**
 * Landlord reports: income, occupancy and receivables. Money figures are for
 * owners and administrators; staff do not see them.
 */
@ApiTags('Reports')
@ApiBearerAuth('JWT-auth')
@Controller('property-groups/:pgId/reports')
@UseGuards(JwtAuthGuard, OrgScopeGuard, PlanAccessGuard, OrgRoleGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @RequirePaidFeature(PERMISSION_CODES.REPORT_VIEW)
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Income, occupancy and receivables roll-ups' })
  summary(
    @Param('pgId') pgId: string,
    @Query() query: ReportQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.reports.build(pgId, allowed, query.months);
  }

  @Get('export')
  @RequirePaidFeature(PERMISSION_CODES.REPORT_EXPORT)
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Download one report as a CSV file' })
  async export(
    @Param('pgId') pgId: string,
    @Query() query: ReportExportQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
    @Res() response: Response,
  ) {
    const { filename, csv } = await this.reports.exportCsv(
      pgId,
      allowed,
      query.report ?? 'income',
      query.months ?? 6,
    );
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.send(csv);
  }
}
