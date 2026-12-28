import { AdminPermissionGuard } from './access/admin-permission.guard';
import {
  AdminSelfService,
  CurrentAdminAccess,
  RequirePermission,
} from './access/require-permission.decorator';
import { ADMIN_PERMISSION_CODES } from './access/admin-permission-codes';
import { hasPermission, type AdminAccess } from './access/admin-access';
import {
  Body,
  Controller,
  ForbiddenException,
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
@UseGuards(
  JwtAuthGuard,
  RolesGuard,
  UserTypeGuard,
  OrgScopeGuard,
  AdminPermissionGuard,
)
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
  @RequirePermission(ADMIN_PERMISSION_CODES.USER_VIEW)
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
  @RequirePermission(ADMIN_PERMISSION_CODES.USER_VIEW)
  async getUserDetails(@Param('id') id: string) {
    return this.adminService.getUserDetails(id);
  }

  @Patch('users/:id')
  @RequirePermission(ADMIN_PERMISSION_CODES.USER_EDIT)
  async updateUser(
    @GetUser('id') currentUserId: string,
    @CurrentAdminAccess() access: AdminAccess,
    @Param('id') id: string,
    @Body() dto: AdminUpdateUserDto,
  ) {
    return this.adminService.updateUser(currentUserId, id, dto, access);
  }

  @Post('users/:id/resend-invite')
  @RequirePermission(ADMIN_PERMISSION_CODES.USER_CREATE)
  async resendUserInvite(
    @GetUser('id') currentUserId: string,
    @Param('id') id: string,
  ) {
    return this.adminService.resendUserInvite(currentUserId, id);
  }

  @Post('users')
  @RequirePermission(ADMIN_PERMISSION_CODES.USER_CREATE)
  async createUser(
    @GetUser('id') currentUserId: string,
    @CurrentAdminAccess() access: AdminAccess,
    @Body() dto: CreateAdminUserDto,
  ) {
    return this.adminService.createUser(currentUserId, dto, access);
  }

  @Get('property-groups')
  @RequirePermission(ADMIN_PERMISSION_CODES.ORG_VIEW)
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
  @RequirePermission(ADMIN_PERMISSION_CODES.ORG_CREATE)
  async createPropertyGroup(
    @GetUser('id') currentUserId: string,
    @Body() dto: CreateAdminPropertyGroupDto,
  ) {
    return this.adminService.createPropertyGroup(currentUserId, dto);
  }

  @Patch('property-groups/:id')
  @RequirePermission(ADMIN_PERMISSION_CODES.ORG_EDIT)
  async updatePropertyGroup(
    @GetUser('id') currentUserId: string,
    @CurrentAdminAccess() access: AdminAccess,
    @Param('id') id: string,
    @Body() dto: AdminUpdatePropertyGroupDto,
  ) {
    // Suspending or reinstating needs its own permission on top of editing.
    if (
      (dto.status !== undefined ||
        dto.suspensionReason !== undefined ||
        dto.suspensionNote !== undefined) &&
      !hasPermission(access, ADMIN_PERMISSION_CODES.ORG_SUSPEND)
    ) {
      throw new ForbiddenException(
        'Your team role cannot suspend or reinstate a business',
      );
    }
    return this.adminService.updatePropertyGroup(currentUserId, id, dto);
  }

  @Get('property-groups/:id/details')
  @RequirePermission(ADMIN_PERMISSION_CODES.ORG_VIEW)
  async getPropertyGroupDetails(@Param('id') id: string) {
    return this.adminService.getPropertyGroupDetails(id);
  }

  @Get('stats')
  @RequirePermission(ADMIN_PERMISSION_CODES.DASHBOARD_VIEW)
  async getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('subscriptions')
  @RequirePermission(ADMIN_PERMISSION_CODES.SUBSCRIPTION_VIEW)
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
  @RequirePermission(ADMIN_PERMISSION_CODES.SUBSCRIPTION_ASSIGN)
  async assignSubscription(
    @GetUser('id') currentUserId: string,
    @Body() dto: AssignSubscriptionDto,
  ) {
    return this.adminService.assignSubscription(currentUserId, dto);
  }

  @Post('subscription-plans')
  @RequirePermission(ADMIN_PERMISSION_CODES.PLAN_CREATE)
  async createSubscriptionPlan(
    @GetUser('id') currentUserId: string,
    @Body() dto: CreateSubscriptionPlanDto,
  ) {
    return this.adminService.createSubscriptionPlan(currentUserId, dto);
  }

  @Get('subscription-plans')
  @RequirePermission(ADMIN_PERMISSION_CODES.PLAN_VIEW)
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
  @RequirePermission(ADMIN_PERMISSION_CODES.PLAN_EDIT)
  async updateSubscriptionPlan(
    @GetUser('id') currentUserId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionPlanDto,
  ) {
    return this.adminService.updateSubscriptionPlan(currentUserId, id, dto);
  }

  @Patch('subscription-plans/:id/status')
  @RequirePermission(ADMIN_PERMISSION_CODES.PLAN_EDIT)
  async updateSubscriptionPlanStatus(
    @Param('id') id: string,
    @Body() dto: UpdateSubscriptionPlanStatusDto,
  ) {
    return this.adminService.updateSubscriptionPlanStatus(id, dto.status);
  }

  @Get('access/menus')
  @RequirePermission(ADMIN_PERMISSION_CODES.PLAN_VIEW)
  async getAccessMenus() {
    return this.adminService.getAccessMenus();
  }

  @Get('access/permissions')
  @RequirePermission(ADMIN_PERMISSION_CODES.PLAN_VIEW)
  async getAccessPermissions() {
    return this.adminService.getAccessPermissions();
  }

  /** The caller's own team roles, menus and permissions, for the sidebar. */
  @Get('me/access')
  @AdminSelfService()
  getMyAccess(@CurrentAdminAccess() access: AdminAccess) {
    return access;
  }

  /** Active roles that can be given to a RentHub team member. */
  @Get('access/roles')
  @RequirePermission(ADMIN_PERMISSION_CODES.USER_ASSIGN_ROLE)
  async getAssignableRoles(@CurrentAdminAccess() access: AdminAccess) {
    return this.adminService.getAssignableRoles(access);
  }

  @Get('audit')
  @RequirePermission(ADMIN_PERMISSION_CODES.AUDIT_VIEW)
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
