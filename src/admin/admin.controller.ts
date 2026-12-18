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
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { SystemScope } from '../common/scope/system-scope.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole, UserType } from '../generated/prisma/client';
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { AdminService } from './admin.service';
import { AdminUpdateUserDto } from './dto/admin-update-user.dto';
import { AdminUpdatePropertyGroupDto } from './dto/admin-update-property-group.dto';
import { AssignSubscriptionDto } from './dto/assign-subscription.dto';
import { CreateAdminUserDto } from './dto/create-admin-user.dto';
import { CreateAdminPropertyGroupDto } from './dto/create-admin-property-group.dto';
import { CreateSubscriptionPlanDto } from './dto/create-subscription-plan.dto';
import { UpdateSubscriptionPlanDto } from './dto/update-subscription-plan.dto';
import { UpdateSubscriptionPlanStatusDto } from './dto/update-subscription-plan-status.dto';

@ApiTags('Admin')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard, UserTypeGuard, OrgScopeGuard)
@Roles(UserRole.ADMIN)
@UserTypes(UserType.SYSTEM_ADMIN)
// The platform admin reads across every organization by definition. Both
// layers are verified independently above (role ADMIN *and* userType
// SYSTEM_ADMIN), which is what earns the unscoped access.
@SystemScope('platform administration spans every organization')
@ApiBearerAuth('JWT-auth')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('users')
  async getUsers(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('userType') userType?: UserType,
    @Query('isActive') isActive?: string,
    @Query('search') search?: string,
    @Query('sort') sort?: string,
    @Query('order') order?: 'asc' | 'desc',
  ) {
    return this.adminService.getUsers({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      userType,
      isActive: typeof isActive === 'string' ? isActive === 'true' : undefined,
      search,
      sort,
      order,
    });
  }

  @Get('users/:id/details')
  async getUserDetails(@Param('id') id: string) {
    return this.adminService.getUserDetails(id);
  }

  @Patch('users/:id')
  async updateUser(
    @GetUser('id') currentUserId: string,
    @Param('id') id: string,
    @Body() dto: AdminUpdateUserDto,
  ) {
    return this.adminService.updateUser(currentUserId, id, dto);
  }

  @Post('users/:id/resend-invite')
  async resendUserInvite(
    @GetUser('id') currentUserId: string,
    @Param('id') id: string,
  ) {
    return this.adminService.resendUserInvite(currentUserId, id);
  }

  @Post('users')
  async createUser(
    @GetUser('id') currentUserId: string,
    @Body() dto: CreateAdminUserDto,
  ) {
    return this.adminService.createUser(currentUserId, dto);
  }

  @Get('property-groups')
  async getPropertyGroups(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('search') search?: string,
    @Query('status') status?: 'ACTIVE' | 'SUSPENDED',
    @Query('sort') sort?: string,
    @Query('order') order?: 'asc' | 'desc',
  ) {
    return this.adminService.getPropertyGroups({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      search,
      status,
      sort,
      order,
    });
  }

  @Post('property-groups')
  async createPropertyGroup(
    @GetUser('id') currentUserId: string,
    @Body() dto: CreateAdminPropertyGroupDto,
  ) {
    return this.adminService.createPropertyGroup(currentUserId, dto);
  }

  @Patch('property-groups/:id')
  async updatePropertyGroup(
    @Param('id') id: string,
    @Body() dto: AdminUpdatePropertyGroupDto,
  ) {
    return this.adminService.updatePropertyGroup(id, dto);
  }

  @Get('property-groups/:id/details')
  async getPropertyGroupDetails(@Param('id') id: string) {
    return this.adminService.getPropertyGroupDetails(id);
  }

  @Get('stats')
  async getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('subscriptions')
  async getSubscriptions(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('status') status?: 'ACTIVE' | 'TRIAL' | 'EXPIRED' | 'CANCELLED',
    @Query('plan') plan?: string,
    @Query('sort') sort?: string,
    @Query('order') order?: 'asc' | 'desc',
  ) {
    return this.adminService.getSubscriptions({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      status,
      plan,
      sort,
      order,
    });
  }

  @Post('subscriptions')
  async assignSubscription(
    @GetUser('id') currentUserId: string,
    @Body() dto: AssignSubscriptionDto,
  ) {
    return this.adminService.assignSubscription(currentUserId, dto);
  }

  @Post('subscription-plans')
  async createSubscriptionPlan(
    @GetUser('id') currentUserId: string,
    @Body() dto: CreateSubscriptionPlanDto,
  ) {
    return this.adminService.createSubscriptionPlan(currentUserId, dto);
  }

  @Get('subscription-plans')
  async getSubscriptionPlans(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('search') search?: string,
    @Query('includeInactive') includeInactive?: string,
    @Query('sort') sort?: string,
    @Query('order') order?: 'asc' | 'desc',
  ) {
    return this.adminService.getSubscriptionPlans({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      search,
      includeInactive: includeInactive === 'true',
      sort,
      order,
    });
  }

  @Patch('subscription-plans/:id')
  async updateSubscriptionPlan(
    @GetUser('id') currentUserId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionPlanDto,
  ) {
    return this.adminService.updateSubscriptionPlan(currentUserId, id, dto);
  }

  @Patch('subscription-plans/:id/status')
  async updateSubscriptionPlanStatus(
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionPlanStatusDto,
  ) {
    return this.adminService.updateSubscriptionPlanStatus(id, dto.status);
  }

  @Get('access/menus')
  async getAccessMenus() {
    return this.adminService.getAccessMenus();
  }

  @Get('access/permissions')
  async getAccessPermissions() {
    return this.adminService.getAccessPermissions();
  }

  @Get('audit')
  async getAudit(
    @Query('page') page = 1,
    @Query('limit') limit = 50,
    @Query('tableName') tableName?: string,
    @Query('userId') userId?: string,
    @Query('action') action?: 'INSERT' | 'UPDATE' | 'DELETE',
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    return this.adminService.getAudit({
      page: Number(page) || 1,
      limit: Number(limit) || 50,
      tableName,
      userId,
      action,
      dateFrom,
      dateTo,
    });
  }
}
