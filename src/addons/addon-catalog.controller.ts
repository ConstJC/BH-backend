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
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { UserType } from '../generated/prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/types';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { PlanAccessGuard } from '../access-control/plan-access.guard';
import { RequireMenu } from '../access-control/decorators/require-menu.decorator';
import { RequirePermission } from '../access-control/decorators/require-permission.decorator';
import { MENU_CODES } from '../access-control/constants/menu-codes';
import { PERMISSION_CODES } from '../access-control/constants/permission-codes';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import { AddonCatalogService } from './addon-catalog.service';
import { CreateAddonCatalogDto } from './dto/create-addon-catalog.dto';
import { UpdateAddonCatalogDto } from './dto/update-addon-catalog.dto';
import { ListAddonCatalogQueryDto } from './dto/list-addon-catalog-query.dto';

/**
 * The organization's view of the add-on catalog.
 *
 * Reads return the platform entries alongside the org's own; writes only ever
 * create or change the org's own. Attempting to edit a platform entry is a 403,
 * not a silent no-op.
 */
@ApiTags('Add-ons')
@Controller('property-groups/:pgId/addon-catalog')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, UserTypeGuard, OrgScopeGuard)
@UserTypes(UserType.LANDLORD, UserType.SYSTEM_ADMIN)
export class AddonCatalogController {
  constructor(private readonly addons: AddonCatalogService) {}

  @Get()
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_ADDONS)
  @RequirePermission(PERMISSION_CODES.ADDON_VIEW)
  @ApiOperation({
    summary: "Platform add-ons plus this organization's own",
  })
  @ApiResponse({ status: 200, description: 'Paginated list' })
  findAll(
    @Param('pgId') pgId: string,
    @Query() query: ListAddonCatalogQueryDto,
  ) {
    return this.addons.findAllForOrg(pgId, query);
  }

  @Post()
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // The catalog is shared by every property, so changing it is not something
  // a staff member (who may be limited to some properties) does.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_ADDONS)
  @RequirePermission(PERMISSION_CODES.ADDON_MANAGE)
  @ApiOperation({ summary: 'Create a custom add-on for this organization' })
  @ApiResponse({ status: 201, description: 'Add-on created' })
  @ApiResponse({
    status: 409,
    description: 'Unit of measure on a non-metered add-on',
  })
  create(
    @Param('pgId') pgId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateAddonCatalogDto,
  ) {
    return this.addons.createForOrg(pgId, user.sub, dto);
  }

  @Patch(':catalogId')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // The catalog is shared by every property, so changing it is not something
  // a staff member (who may be limited to some properties) does.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_ADDONS)
  @RequirePermission(PERMISSION_CODES.ADDON_MANAGE)
  @ApiOperation({ summary: 'Update an add-on — org-owned entries only' })
  @ApiResponse({ status: 200, description: 'Add-on updated' })
  @ApiResponse({ status: 403, description: 'Platform or other-org add-on' })
  @ApiResponse({ status: 404, description: 'Not found' })
  update(
    @Param('pgId') pgId: string,
    @Param('catalogId') catalogId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateAddonCatalogDto,
  ) {
    return this.addons.updateForOrg(pgId, catalogId, user.sub, dto);
  }
}
