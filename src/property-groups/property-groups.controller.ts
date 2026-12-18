import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { UserType } from '../generated/prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/types';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { SystemScope } from '../common/scope/system-scope.decorator';
import { OrgRoleGuard } from './guards/org-role.guard';
import { OrgRoles } from './decorators/org-roles.decorator';
import { PropertyGroupsService } from './property-groups.service';
import { CreatePropertyGroupDto } from './dto/create-property-group.dto';
import { UpdatePropertyGroupDto } from './dto/update-property-group.dto';
import { InviteMemberDto } from './dto/invite-member.dto';
import { RequestPlanDto } from './dto/request-plan.dto';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto';

@ApiTags('Property Groups')
@Controller('property-groups')
@UseGuards(JwtAuthGuard, UserTypeGuard, OrgScopeGuard)
@UserTypes(UserType.LANDLORD, UserType.SYSTEM_ADMIN)
@ApiBearerAuth('JWT-auth')
export class PropertyGroupsController {
  constructor(private readonly propertyGroupsService: PropertyGroupsService) {}

  @Post()
  @SystemScope('creating an organization, before any scope exists')
  @ApiOperation({ summary: 'Create a property group (org)' })
  @ApiResponse({ status: 201, description: 'Property group created' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreatePropertyGroupDto,
  ) {
    return this.propertyGroupsService.create(user.sub, dto);
  }

  @Get()
  @SystemScope('lists only the organizations the caller is a member of')
  @ApiOperation({ summary: 'List property groups for current user' })
  @ApiResponse({
    status: 200,
    description: 'List of property groups with subscription',
  })
  async findAll(@CurrentUser() user: JwtPayload) {
    return this.propertyGroupsService.findAll(user.sub);
  }

  @Patch(':pgId')
  @UseGuards(OrgRoleGuard)
  @OrgRoles('OWNER')
  @ApiOperation({ summary: 'Update property group (OWNER only)' })
  @ApiResponse({ status: 200, description: 'Updated' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async update(
    @Param('pgId') pgId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdatePropertyGroupDto,
  ) {
    return this.propertyGroupsService.update(pgId, user.sub, dto);
  }

  @Get(':pgId/members')
  @ApiOperation({ summary: 'List members of property group' })
  @ApiResponse({ status: 200, description: 'List of members' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async findMembers(@Param('pgId') pgId: string) {
    return this.propertyGroupsService.findMembers(pgId);
  }

  @Post(':pgId/members')
  @UseGuards(OrgRoleGuard)
  @OrgRoles('OWNER')
  @ApiOperation({ summary: 'Invite/add member (OWNER only)' })
  @ApiResponse({ status: 201, description: 'Member added' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 409, description: 'Already a member' })
  async addMember(
    @Param('pgId') pgId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: InviteMemberDto,
  ) {
    return this.propertyGroupsService.addMember(pgId, user.sub, dto);
  }

  @Patch(':pgId/members/:mId')
  @UseGuards(OrgRoleGuard)
  @OrgRoles('OWNER')
  @ApiOperation({ summary: 'Update member role (OWNER only)' })
  @ApiResponse({ status: 200, description: 'Updated' })
  @ApiResponse({ status: 400, description: 'Cannot demote last OWNER' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async updateMemberRole(
    @Param('pgId') pgId: string,
    @Param('mId') mId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.propertyGroupsService.updateMemberRole(
      pgId,
      mId,
      user.sub,
      dto,
    );
  }

  @Delete(':pgId/members/:mId')
  @UseGuards(OrgRoleGuard)
  @OrgRoles('OWNER')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove member (OWNER only)' })
  @ApiResponse({ status: 204, description: 'Removed' })
  @ApiResponse({ status: 400, description: 'Cannot remove last OWNER' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async removeMember(
    @Param('pgId') pgId: string,
    @Param('mId') mId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.propertyGroupsService.removeMember(pgId, mId, user.sub);
  }

  @Get(':pgId/subscription')
  @ApiOperation({ summary: 'Get subscription and usage for property group' })
  @ApiResponse({ status: 200, description: 'Subscription and usage' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async getSubscription(@Param('pgId') pgId: string) {
    return this.propertyGroupsService.getSubscription(pgId);
  }

  @Get(':pgId/subscription/overview')
  @ApiOperation({
    summary:
      'Subscription state (none, active, expiring soon, expired) and the plans on offer',
  })
  @ApiResponse({ status: 200, description: 'State and plans' })
  async getSubscriptionOverview(@Param('pgId') pgId: string) {
    return this.propertyGroupsService.getSubscriptionOverview(pgId);
  }

  @Post(':pgId/subscription/request')
  @UseGuards(OrgRoleGuard)
  @OrgRoles('OWNER', 'ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ask the platform admins to put this group on a plan',
  })
  @ApiResponse({ status: 201, description: 'Request sent' })
  @ApiResponse({ status: 400, description: 'Already requested recently' })
  async requestPlan(
    @Param('pgId') pgId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: RequestPlanDto,
  ) {
    return this.propertyGroupsService.requestPlan(pgId, user.sub, dto);
  }

  @Get(':pgId/stats/overview')
  @ApiOperation({ summary: 'Get overview statistics for landlord dashboard' })
  @ApiResponse({ status: 200, description: 'Overview statistics' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async getOverviewStats(@Param('pgId') pgId: string) {
    return this.propertyGroupsService.getOverviewStats(pgId);
  }
}
