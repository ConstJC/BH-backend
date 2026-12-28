import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { SystemScope } from '../common/scope/system-scope.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { UserRole, UserType } from '../generated/prisma/client';
import { AdminPermissionGuard } from '../admin/access/admin-permission.guard';
import {
  CurrentAdminAccess,
  RequirePermission,
} from '../admin/access/require-permission.decorator';
import { ADMIN_PERMISSION_CODES } from '../admin/access/admin-permission-codes';
import type { AdminAccess } from '../admin/access/admin-access';
import { UpdateRolePermissionAccessDto } from './dto/update-role-permission-access.dto';
import { AdminSettingsService } from './admin-settings.service';
import { CreateAccessMenuDto } from './dto/create-access-menu.dto';
import { CreateAccessRoleDto } from './dto/create-access-role.dto';
import { ListAccessQueryDto } from './dto/list-access-query.dto';
import { UpdateAccessMenuDto } from './dto/update-access-menu.dto';
import { UpdateAccessRoleDto } from './dto/update-access-role.dto';
import { UpdateRoleMenuAccessDto } from './dto/update-role-menu-access.dto';

@ApiTags('Admin Settings')
@Controller('admin/settings')
@UseGuards(
  JwtAuthGuard,
  RolesGuard,
  UserTypeGuard,
  OrgScopeGuard,
  AdminPermissionGuard,
)
@Roles(UserRole.ADMIN)
@UserTypes(UserType.SYSTEM_ADMIN)
// Roles and menus are platform-wide catalogs, not organization data.
@SystemScope('platform admin settings are not organization-scoped')
@ApiBearerAuth('JWT-auth')
export class AdminSettingsController {
  constructor(private readonly service: AdminSettingsService) {}

  @Get('menus')
  @RequirePermission(ADMIN_PERMISSION_CODES.MENU_VIEW)
  async listMenus(@Query() query: ListAccessQueryDto) {
    return this.service.listMenus(query);
  }

  @Post('menus')
  @RequirePermission(ADMIN_PERMISSION_CODES.MENU_MANAGE)
  async createMenu(
    @Body() dto: CreateAccessMenuDto,
    @GetUser('id') userId: string,
  ) {
    return this.service.createMenu(dto, userId);
  }

  @Get('menus/:id')
  @RequirePermission(ADMIN_PERMISSION_CODES.MENU_VIEW)
  async getMenu(@Param('id') id: string) {
    return this.service.getMenu(id);
  }

  @Patch('menus/:id')
  @RequirePermission(ADMIN_PERMISSION_CODES.MENU_MANAGE)
  async updateMenu(
    @Param('id') id: string,
    @Body() dto: UpdateAccessMenuDto,
    @GetUser('id') userId: string,
  ) {
    return this.service.updateMenu(id, dto, userId);
  }

  @Patch('menus/:id/archive')
  @RequirePermission(ADMIN_PERMISSION_CODES.MENU_MANAGE)
  async archiveMenu(@Param('id') id: string, @GetUser('id') userId: string) {
    return this.service.archiveMenu(id, userId);
  }

  @Patch('menus/:id/restore')
  @RequirePermission(ADMIN_PERMISSION_CODES.MENU_MANAGE)
  async restoreMenu(@Param('id') id: string, @GetUser('id') userId: string) {
    return this.service.restoreMenu(id, userId);
  }

  @Get('roles')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_VIEW)
  async listRoles(@Query() query: ListAccessQueryDto) {
    return this.service.listRoles(query);
  }

  @Post('roles')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_MANAGE)
  async createRole(
    @Body() dto: CreateAccessRoleDto,
    @GetUser('id') userId: string,
  ) {
    return this.service.createRole(dto, userId);
  }

  @Get('roles/:id')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_VIEW)
  async getRole(@Param('id') id: string) {
    return this.service.getRole(id);
  }

  @Patch('roles/:id')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_MANAGE)
  async updateRole(
    @Param('id') id: string,
    @Body() dto: UpdateAccessRoleDto,
    @GetUser('id') userId: string,
  ) {
    return this.service.updateRole(id, dto, userId);
  }

  @Patch('roles/:id/archive')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_MANAGE)
  async archiveRole(@Param('id') id: string, @GetUser('id') userId: string) {
    return this.service.archiveRole(id, userId);
  }

  @Patch('roles/:id/restore')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_MANAGE)
  async restoreRole(@Param('id') id: string, @GetUser('id') userId: string) {
    return this.service.restoreRole(id, userId);
  }

  @Get('roles/:id/access')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_VIEW)
  async getRoleAccess(@Param('id') id: string) {
    return this.service.getRoleAccess(id);
  }

  @Put('roles/:id/access/menus')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_MANAGE)
  async updateRoleMenuAccess(
    @Param('id') id: string,
    @Body() dto: UpdateRoleMenuAccessDto,
    @GetUser('id') userId: string,
  ) {
    return this.service.updateRoleMenuAccess(id, dto, userId);
  }

  @Get('permissions')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_VIEW)
  async listPermissions() {
    return this.service.listPermissions();
  }

  @Put('roles/:id/access/permissions')
  @RequirePermission(ADMIN_PERMISSION_CODES.ROLE_MANAGE)
  async updateRolePermissionAccess(
    @Param('id') id: string,
    @Body() dto: UpdateRolePermissionAccessDto,
    @GetUser('id') userId: string,
    @CurrentAdminAccess() access: AdminAccess,
  ) {
    return this.service.updateRolePermissionAccess(id, dto, userId, access);
  }
}
