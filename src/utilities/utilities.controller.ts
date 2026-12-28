import { AllowedPropertyIds } from '../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../common/helpers/property-access.helper';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { PlanAccessGuard } from '../access-control/plan-access.guard';
import { RequirePaidFeature } from '../access-control/decorators/require-paid-feature.decorator';
import { PERMISSION_CODES } from '../access-control/constants/permission-codes';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import type { AppRequest } from '../common/types/app-request';
import { MetersService, type Actor } from './meters.service';
import { AccountsService } from './accounts.service';
import { RunsService } from './runs.service';
import { AssignmentsService } from './assignments.service';
import { UtilitySetupService } from './setup.service';
import {
  BatchReadingsDto,
  ComputeRunDto,
  CreateAccountDto,
  CreateMeterDto,
  CreateReadingDto,
  CreateUnitAddonDto,
  EndUnitAddonDto,
  ReplaceMeterDto,
  SetMembersDto,
  SetOccupantCountDto,
  SetupUtilitiesDto,
  UpdateAccountDto,
  UpdateMeterDto,
  VoidDto,
  WorklistQueryDto,
} from './dto/utility.dto';

const actorOf = (request: AppRequest): Actor => ({
  userId: request.user!.id,
  orgRole: request.orgMember?.role?.code ?? '',
});

/**
 * Meters, readings, utility accounts and allocation runs. STAFF can read and
 * record readings; setting up and finalizing charges is for OWNER and ADMIN.
 */
@ApiTags('Utilities')
@ApiBearerAuth('JWT-auth')
@Controller('property-groups/:pgId')
@UseGuards(JwtAuthGuard, OrgScopeGuard, PlanAccessGuard, OrgRoleGuard)
export class UtilitiesController {
  constructor(
    private readonly meters: MetersService,
    private readonly accounts: AccountsService,
    private readonly runs: RunsService,
    private readonly assignments: AssignmentsService,
    private readonly setup: UtilitySetupService,
  ) {}

  // --- Meters and readings ---------------------------------------------------

  @Get('properties/:propertyId/meters')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_VIEW)
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listMeters(
    @Param('propertyId') propertyId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.meters.list(propertyId, allowed);
  }

  @Post('properties/:propertyId/meters')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN')
  createMeter(
    @Param('pgId') pgId: string,
    @Param('propertyId') propertyId: string,
    @Req() request: AppRequest,
    @Body() dto: CreateMeterDto,
  ) {
    return this.meters.create(pgId, actorOf(request), propertyId, dto);
  }

  @Patch('meters/:meterId')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN')
  updateMeter(
    @Param('meterId') meterId: string,
    @Req() request: AppRequest,
    @Body() dto: UpdateMeterDto,
  ) {
    return this.meters.update(meterId, actorOf(request), dto);
  }

  @Post('meters/:meterId/replace')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN')
  replaceMeter(
    @Param('pgId') pgId: string,
    @Param('meterId') meterId: string,
    @Req() request: AppRequest,
    @Body() dto: ReplaceMeterDto,
  ) {
    return this.meters.replace(pgId, actorOf(request), meterId, dto);
  }

  @Get('meters/:meterId/readings')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_VIEW)
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listReadings(
    @Param('meterId') meterId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.meters.readings(meterId, allowed);
  }

  @Post('meters/:meterId/readings')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  addReading(
    @Param('pgId') pgId: string,
    @Param('meterId') meterId: string,
    @Req() request: AppRequest,
    @Body() dto: CreateReadingDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.meters.addReading(
      pgId,
      actorOf(request),
      meterId,
      dto,
      allowed,
    );
  }

  @Post('properties/:propertyId/utility-setup')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary:
      'Set up water and electricity in one go: accounts, room meters with their starting readings, and the rooms that are billed. All or nothing.',
  })
  setupUtilities(
    @Param('pgId') pgId: string,
    @Param('propertyId') propertyId: string,
    @Req() request: AppRequest,
    @Body() dto: SetupUtilitiesDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.setup.setup(pgId, actorOf(request), propertyId, dto, allowed);
  }

  @Post('properties/:propertyId/readings/batch')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary:
      'Save a table of readings taken on one date. Each row succeeds or fails on its own; charges are then refreshed and, where safe, finalized.',
  })
  recordReadings(
    @Param('pgId') pgId: string,
    @Param('propertyId') propertyId: string,
    @Req() request: AppRequest,
    @Body() dto: BatchReadingsDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.setup.recordBatch(
      pgId,
      actorOf(request),
      propertyId,
      dto,
      allowed,
    );
  }

  @Post('readings/:readingId/void')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN')
  voidReading(
    @Param('readingId') readingId: string,
    @Req() request: AppRequest,
    @Body() dto: VoidDto,
  ) {
    return this.meters.voidReading(readingId, actorOf(request), dto.reason);
  }

  @Get('readings/worklist')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_VIEW)
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Rooms to read, by floor then room' })
  worklist(
    @Param('pgId') pgId: string,
    @Query() query: WorklistQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.meters.worklist(
      pgId,
      query.propertyId,
      query.accountId,
      allowed,
    );
  }

  @Post('utility-photos')
  @RequirePaidFeature(PERMISSION_CODES.UTILITY_READING_RECORD)
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('photo', {
      storage: memoryStorage(),
      limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    }),
  )
  uploadPhoto(
    @Param('pgId') pgId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.meters.uploadPhoto(pgId, file);
  }

  // --- Accounts --------------------------------------------------------------

  @Get('properties/:propertyId/utility-accounts')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listAccounts(
    @Param('propertyId') propertyId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.accounts.list(propertyId, allowed);
  }

  @Post('properties/:propertyId/utility-accounts')
  @OrgRoles('OWNER', 'ADMIN')
  createAccount(
    @Param('pgId') pgId: string,
    @Param('propertyId') propertyId: string,
    @Req() request: AppRequest,
    @Body() dto: CreateAccountDto,
  ) {
    return this.accounts.create(pgId, actorOf(request), propertyId, dto);
  }

  @Patch('utility-accounts/:accountId')
  @OrgRoles('OWNER', 'ADMIN')
  updateAccount(
    @Param('accountId') accountId: string,
    @Req() request: AppRequest,
    @Body() dto: UpdateAccountDto,
  ) {
    return this.accounts.update(accountId, actorOf(request), dto);
  }

  @Delete('utility-accounts/:accountId')
  @OrgRoles('OWNER', 'ADMIN')
  removeAccount(
    @Param('accountId') accountId: string,
    @Req() request: AppRequest,
  ) {
    return this.accounts.remove(accountId, actorOf(request));
  }

  @Get('utility-accounts/:accountId/members')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listMembers(
    @Param('accountId') accountId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.accounts.members(accountId, allowed);
  }

  @Put('utility-accounts/:accountId/members')
  @OrgRoles('OWNER', 'ADMIN')
  setMembers(
    @Param('pgId') pgId: string,
    @Param('accountId') accountId: string,
    @Req() request: AppRequest,
    @Body() dto: SetMembersDto,
  ) {
    return this.accounts.setMembers(pgId, actorOf(request), accountId, dto);
  }

  // --- Allocation runs -------------------------------------------------------

  @Get('utility-accounts/:accountId/runs')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listRuns(
    @Param('accountId') accountId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.runs.list(accountId, allowed);
  }

  @Post('utility-accounts/:accountId/runs')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Compute or refresh the draft run' })
  async computeRun(
    @Param('pgId') pgId: string,
    @Param('accountId') accountId: string,
    @Body() dto: ComputeRunDto,
  ) {
    return { run: await this.runs.compute(pgId, accountId, dto.upTo) };
  }

  @Get('allocation-runs/:runId')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  findRun(
    @Param('runId') runId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.runs.findOne(runId, allowed);
  }

  @Post('allocation-runs/:runId/finalize')
  @OrgRoles('OWNER', 'ADMIN')
  finalizeRun(
    @Param('pgId') pgId: string,
    @Param('runId') runId: string,
    @Req() request: AppRequest,
  ) {
    return this.runs.finalize(pgId, runId, request.user!.id);
  }

  @Post('allocation-runs/:runId/void')
  @OrgRoles('OWNER')
  voidRun(@Param('runId') runId: string, @Req() request: AppRequest) {
    return this.runs.void(runId, request.user!.id);
  }

  // --- Headcount and flat add-ons --------------------------------------------

  @Get('leases/:leaseId/occupant-counts')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listOccupants(
    @Param('leaseId') leaseId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.assignments.occupantCounts(leaseId, allowed);
  }

  @Post('leases/:leaseId/occupant-counts')
  @OrgRoles('OWNER', 'ADMIN')
  setOccupants(
    @Param('pgId') pgId: string,
    @Param('leaseId') leaseId: string,
    @Req() request: AppRequest,
    @Body() dto: SetOccupantCountDto,
  ) {
    return this.assignments.setOccupantCount(
      pgId,
      actorOf(request),
      leaseId,
      dto,
    );
  }

  @Get('units/:unitId/addons')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  listUnitAddons(
    @Param('unitId') unitId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.assignments.unitAddons(unitId, allowed);
  }

  @Post('units/:unitId/addons')
  @OrgRoles('OWNER', 'ADMIN')
  addUnitAddon(
    @Param('pgId') pgId: string,
    @Param('unitId') unitId: string,
    @Req() request: AppRequest,
    @Body() dto: CreateUnitAddonDto,
  ) {
    return this.assignments.addUnitAddon(pgId, actorOf(request), unitId, dto);
  }

  @Post('unit-addons/:unitAddonId/end')
  @OrgRoles('OWNER', 'ADMIN')
  endUnitAddon(
    @Param('unitAddonId') unitAddonId: string,
    @Req() request: AppRequest,
    @Body() dto: EndUnitAddonDto,
  ) {
    return this.assignments.endUnitAddon(actorOf(request), unitAddonId, dto);
  }
}
