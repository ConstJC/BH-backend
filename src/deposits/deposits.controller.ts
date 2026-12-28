import { AllowedPropertyIds } from '../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../common/helpers/property-access.helper';
import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { DepositsService } from './deposits.service';
import { AddDepositEntryDto } from './dto/add-deposit-entry.dto';
import { RecordInspectionDto } from './dto/record-inspection.dto';

@ApiTags('Deposits & Move-Out')
@ApiBearerAuth()
@Controller('property-groups/:pgId')
@UseGuards(JwtAuthGuard, OrgScopeGuard, OrgRoleGuard)
export class DepositsController {
  constructor(private readonly deposits: DepositsService) {}

  @Get('leases/:leaseId/deposit')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Deposit ledger entries and running balance' })
  getLedger(
    @Param('leaseId') leaseId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.deposits.getLedger(leaseId, allowed);
  }

  @Post('leases/:leaseId/deposit/entries')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Append a signed deposit entry',
    description:
      'Collection, deduction, refund, forfeiture, apply-to-rent or ' +
      'carry-forward. Append-only: a correction is a new opposing entry, not ' +
      'an edit. Reason is required on every entry.',
  })
  addEntry(
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: AddDepositEntryDto,
  ) {
    return this.deposits.addEntry(leaseId, userId, dto);
  }

  @Post('leases/:leaseId/inspection')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Record a move-out inspection with itemized findings',
    description:
      'The documented basis for deduction entries. Recording it does not move ' +
      'money; each deduction is an explicit ledger entry.',
  })
  recordInspection(
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: RecordInspectionDto,
  ) {
    return this.deposits.recordInspection(leaseId, userId, dto);
  }

  @Get('deposits/pending')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'Ended leases whose deposit is unresolved',
    description:
      'The worklist that makes the zero-balance close gate actionable — ' +
      'without it, a lease that cannot be closed is invisible until someone tries.',
  })
  pending(@AllowedPropertyIds() allowed: AllowedProperties) {
    return this.deposits.pendingSettlements(allowed);
  }
}
