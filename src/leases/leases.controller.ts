import { AllowedPropertyIds } from '../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../common/helpers/property-access.helper';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { LeasesService } from './leases.service';
import { ActivateLeaseDto } from './dto/activate-lease.dto';
import { AddRentScheduleDto } from './dto/add-rent-schedule.dto';
import { CancelLeaseDto } from './dto/cancel-lease.dto';
import { CloseLeaseDto } from './dto/close-lease.dto';
import { CommitLeaseDto } from './dto/commit-lease.dto';
import { CreateLeaseDto } from './dto/create-lease.dto';
import { ListLeasesQueryDto } from './dto/list-leases-query.dto';
import { RenewLeaseDto } from './dto/renew-lease.dto';
import { TerminateLeaseDto } from './dto/terminate-lease.dto';
import { UpdateLeaseDto } from './dto/update-lease.dto';

/**
 * One endpoint per lease transition, all nested under /property-groups/:pgId.
 *
 * v2.1 exposed `GET /leases/:leaseId` and `PATCH /leases/:leaseId` as flat
 * routes with no scope in the path, so the membership guard could not resolve
 * an organization and each handler re-derived it by hand — three of them
 * without any check at all.
 */
@ApiTags('Leases')
@ApiBearerAuth()
@Controller('property-groups/:pgId/leases')
@UseGuards(JwtAuthGuard, OrgScopeGuard, OrgRoleGuard)
export class LeasesController {
  constructor(private readonly leases: LeasesService) {}

  @Get()
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'List leases',
    description:
      'Filter by status, unit, slot, tenant or expiring-before. Each row ' +
      'carries an invoice summary and the transitions available from its state.',
  })
  findAll(
    @Query() query: ListLeasesQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.leases.findAll(query, allowed);
  }

  @Post()
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Create a lease as DRAFT',
    description:
      'Validates the slot requirement against the unit’s occupancy mode. A ' +
      'draft reserves nothing and bills nothing.',
  })
  create(
    @Param('pgId') pgId: string,
    @GetUser('id') userId: string,
    @Body() dto: CreateLeaseDto,
  ) {
    return this.leases.create(pgId, userId, dto);
  }

  @Get(':leaseId')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'Lease detail',
    description:
      'Tenant, unit or bed slot, rent schedule, invoices with lines, deposit ' +
      'ledger, documents, inspections and the renewal chain.',
  })
  findOne(
    @Param('leaseId') leaseId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.leases.findOne(leaseId, allowed);
  }

  @Patch(':leaseId')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Edit a lease',
    description:
      'A DRAFT is freely editable. Once committed only dates, grace and ' +
      'late-fee terms are mutable — rent changes go through the rent schedule.',
  })
  update(
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: UpdateLeaseDto,
  ) {
    return this.leases.update(leaseId, userId, dto);
  }

  @Post(':leaseId/commit')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'DRAFT → PENDING_MOVE_IN',
    description:
      'Reserves the slot inside the transaction and issues the deposit and ' +
      'advance invoice. No rent accrues yet. Two concurrent commits on one bed ' +
      'yield exactly one winner; the loser gets 409 SLOT_ALREADY_TAKEN.',
  })
  commit(
    @Param('pgId') pgId: string,
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: CommitLeaseDto,
  ) {
    return this.leases.commit(pgId, leaseId, userId, dto);
  }

  @Post(':leaseId/activate')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'PENDING_MOVE_IN → ACTIVE',
    description:
      'Manual early activation; the worker does this on the move-in day. ' +
      'Seeds the rent schedule and prorates the first invoice.',
  })
  activate(
    @Param('pgId') pgId: string,
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: ActivateLeaseDto,
  ) {
    return this.leases.activate(pgId, leaseId, userId, dto);
  }

  @Post(':leaseId/rent-schedule')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Add an effective-dated rent change',
    description:
      'Never mutates history — invoices issued at the old rent stay correct.',
  })
  addRentSchedule(
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: AddRentScheduleDto,
  ) {
    return this.leases.addRentSchedule(leaseId, userId, dto);
  }

  @Post(':leaseId/renew')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Create a successor lease in DRAFT',
    description:
      'Sets renewedFromLeaseId and carries the deposit balance forward through ' +
      'the ledger rather than re-collecting it, so tenure and deposit ' +
      'continuity survive.',
  })
  renew(
    @Param('pgId') pgId: string,
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: RenewLeaseDto,
  ) {
    return this.leases.renew(pgId, leaseId, userId, dto);
  }

  @Post(':leaseId/terminate')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'ACTIVE → TERMINATED',
    description:
      'Requires a reason and effective date. Prorates the final period and adds ' +
      'an optional termination fee line.',
  })
  terminate(
    @Param('pgId') pgId: string,
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: TerminateLeaseDto,
  ) {
    return this.leases.terminate(pgId, leaseId, userId, dto);
  }

  @Post(':leaseId/cancel')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'DRAFT | PENDING_MOVE_IN → CANCELLED',
    description:
      'Releases the slot and voids any unpaid deposit or advance invoice. An ' +
      'invoice with money against it is left for a ledger refund instead.',
  })
  cancel(
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: CancelLeaseDto,
  ) {
    return this.leases.cancel(leaseId, userId, dto);
  }

  @Post(':leaseId/close')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'EXPIRED | TERMINATED → CLOSED',
    description:
      'Returns 422 DEPOSIT_UNRESOLVED if the deposit ledger balance is not ' +
      'zero, with the outstanding amount in the response.',
  })
  close(
    @Param('leaseId') leaseId: string,
    @GetUser('id') userId: string,
    @Body() dto: CloseLeaseDto,
  ) {
    return this.leases.close(leaseId, userId, dto);
  }
}
