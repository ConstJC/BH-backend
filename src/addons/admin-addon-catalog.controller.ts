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
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { UserRole, UserType } from '../generated/prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/types';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { SystemScope } from '../common/scope/system-scope.decorator';
import { AdminPermissionGuard } from '../admin/access/admin-permission.guard';
import { RequirePermission } from '../admin/access/require-permission.decorator';
import { ADMIN_PERMISSION_CODES } from '../admin/access/admin-permission-codes';
import { AddonCatalogService } from './addon-catalog.service';
import { CreateAddonCatalogDto } from './dto/create-addon-catalog.dto';
import { UpdateAddonCatalogDto } from './dto/update-addon-catalog.dto';
import { ListAddonCatalogQueryDto } from './dto/list-addon-catalog-query.dto';

/**
 * The platform-wide add-on catalog: Electricity, Water, WiFi.
 *
 * Defined once here and visible to every organization. These rows carry a NULL
 * propertyGroupId, which is what the SHARED scope classification reads to let
 * them through to every org while keeping each org's custom entries private.
 */
@ApiTags('Admin')
@Controller('admin/addon-catalog')
@UseGuards(
  JwtAuthGuard,
  RolesGuard,
  UserTypeGuard,
  OrgScopeGuard,
  AdminPermissionGuard,
)
@Roles(UserRole.ADMIN)
@UserTypes(UserType.SYSTEM_ADMIN)
@SystemScope('the platform add-on catalog belongs to no organization')
@ApiBearerAuth('JWT-auth')
export class AdminAddonCatalogController {
  constructor(private readonly addons: AddonCatalogService) {}

  @Get()
  @RequirePermission(ADMIN_PERMISSION_CODES.ADDON_VIEW)
  @ApiOperation({ summary: 'Platform-wide add-on catalog' })
  @ApiResponse({ status: 200, description: 'Paginated list' })
  findAll(@Query() query: ListAddonCatalogQueryDto) {
    return this.addons.findAllForPlatform(query);
  }

  @Post()
  @RequirePermission(ADMIN_PERMISSION_CODES.ADDON_EDIT)
  @ApiOperation({ summary: 'Create a platform add-on' })
  @ApiResponse({ status: 201, description: 'Add-on created' })
  @ApiResponse({
    status: 409,
    description: 'Unit of measure on a non-metered add-on',
  })
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateAddonCatalogDto) {
    return this.addons.createForPlatform(user.sub, dto);
  }

  @Patch(':catalogId')
  @RequirePermission(ADMIN_PERMISSION_CODES.ADDON_EDIT)
  @ApiOperation({ summary: 'Update a platform add-on' })
  @ApiResponse({ status: 200, description: 'Add-on updated' })
  @ApiResponse({ status: 403, description: 'Not a platform add-on' })
  @ApiResponse({ status: 404, description: 'Not found' })
  update(
    @Param('catalogId') catalogId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateAddonCatalogDto,
  ) {
    return this.addons.updateForPlatform(catalogId, user.sub, dto);
  }
}
