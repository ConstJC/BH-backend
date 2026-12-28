import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipeBuilder,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiConsumes,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { UserType } from '../generated/prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/types';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import { AllowedPropertyIds } from '../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../common/helpers/property-access.helper';
import { PlanAccessGuard } from '../access-control/plan-access.guard';
import { RequireMenu } from '../access-control/decorators/require-menu.decorator';
import { RequirePermission } from '../access-control/decorators/require-permission.decorator';
import { MENU_CODES } from '../access-control/constants/menu-codes';
import { PERMISSION_CODES } from '../access-control/constants/permission-codes';
import { PropertiesService } from './properties.service';
import { UnitSlotsService } from './unit-slots.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';
import { CreateUnitDto } from './dto/create-unit.dto';
import { CreateUnitSlotsDto } from './dto/create-unit-slots.dto';
import { UpdateUnitSlotDto } from './dto/update-unit-slot.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { ListUnitsQueryDto } from './dto/list-units-query.dto';
import { propertyImageMulterOptions } from './property-image.multer';

@ApiTags('Properties')
@Controller()
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, UserTypeGuard, OrgScopeGuard)
@UserTypes(UserType.LANDLORD, UserType.SYSTEM_ADMIN)
export class PropertiesController {
  constructor(
    private readonly propertiesService: PropertiesService,
    private readonly unitSlotsService: UnitSlotsService,
  ) {}

  // Nested under property-groups
  @Post('property-groups/:pgId/properties')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_CREATE)
  @ApiOperation({ summary: 'Create a property' })
  @ApiResponse({ status: 201, description: 'Property created' })
  @ApiResponse({ status: 402, description: 'Plan limit exceeded' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async createProperty(
    @Param('pgId') pgId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreatePropertyDto,
  ) {
    return this.propertiesService.createProperty(pgId, user.sub, dto);
  }

  @Get('property-groups/:pgId/properties')
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_VIEW)
  @ApiOperation({ summary: 'List properties with unit count summary' })
  @ApiResponse({ status: 200, description: 'Paginated list' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async findAllProperties(
    @Param('pgId') pgId: string,
    @Query() pagination: PaginationDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.propertiesService.findAllProperties(pgId, pagination, allowed);
  }

  @Get('property-groups/:pgId/properties/:id')
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_VIEW)
  @ApiOperation({ summary: 'Get property detail' })
  @ApiResponse({ status: 200, description: 'Property detail with unit count' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async findPropertyById(
    @Param('pgId') pgId: string,
    @Param('id') propertyId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.propertiesService.findPropertyById(pgId, propertyId, allowed);
  }

  @Patch('property-groups/:pgId/properties/:id')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_UPDATE)
  @ApiOperation({ summary: 'Update a property' })
  @ApiResponse({ status: 200, description: 'Updated' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async updateProperty(
    @Param('pgId') pgId: string,
    @Param('id') propertyId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdatePropertyDto,
  ) {
    return this.propertiesService.updateProperty(
      pgId,
      propertyId,
      user.sub,
      dto,
    );
  }

  @Post('property-groups/:pgId/properties/:id/image')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_UPDATE)
  @UseInterceptors(FileInterceptor('image', propertyImageMulterOptions))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload/replace a property image' })
  @ApiResponse({ status: 200, description: 'Image uploaded' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async uploadPropertyImage(
    @Param('pgId') pgId: string,
    @Param('id') propertyId: string,
    @CurrentUser() user: JwtPayload,
    @UploadedFile(
      new ParseFilePipeBuilder().build({
        fileIsRequired: true,
        errorHttpStatusCode: HttpStatus.BAD_REQUEST,
      }),
    )
    file: Express.Multer.File,
  ) {
    return this.propertiesService.setPropertyImage(
      pgId,
      propertyId,
      user.sub,
      file,
    );
  }

  @Delete('property-groups/:pgId/properties/:id/image')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_UPDATE)
  @ApiOperation({ summary: 'Remove the property image' })
  @ApiResponse({ status: 200, description: 'Image removed' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async removePropertyImage(
    @Param('pgId') pgId: string,
    @Param('id') propertyId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.propertiesService.removePropertyImage(
      pgId,
      propertyId,
      user.sub,
    );
  }

  @Delete('property-groups/:pgId/properties/:id')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  @OrgRoles('OWNER')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.PROPERTY_DELETE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a property (OWNER only)' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({
    status: 409,
    description: 'Has OCCUPIED units or ACTIVE leases',
  })
  async deleteProperty(
    @Param('pgId') pgId: string,
    @Param('id') propertyId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.propertiesService.deleteProperty(pgId, propertyId, user.sub);
  }

  @Post('property-groups/:pgId/properties/:propId/units')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_CREATE)
  @ApiOperation({ summary: 'Create a unit' })
  @ApiResponse({ status: 201, description: 'Unit created' })
  @ApiResponse({ status: 402, description: 'Plan limit exceeded' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async createUnit(
    @Param('propId') propId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateUnitDto,
  ) {
    return this.propertiesService.createUnit(propId, user.sub, dto);
  }

  @Get('property-groups/:pgId/properties/:propId/units')
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_VIEW)
  @ApiOperation({ summary: 'List units (optional status filter)' })
  @ApiResponse({ status: 200, description: 'Paginated list' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async findUnitsByProperty(
    @Param('propId') propId: string,
    @Query() query: ListUnitsQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    const { page, limit, status } = query;
    return this.propertiesService.findUnitsByProperty(
      propId,
      { page, limit },
      status,
      allowed,
    );
  }

  @Get('property-groups/:pgId/units')
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_VIEW)
  @ApiOperation({
    summary: 'List units across property group (optional status filter)',
  })
  @ApiResponse({ status: 200, description: 'Paginated list' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async findUnitsByPropertyGroup(
    @Param('pgId') pgId: string,
    @Query() query: ListUnitsQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    const { page, limit, status } = query;
    return this.propertiesService.findUnitsByPropertyGroup(
      pgId,
      { page, limit },
      status,
      allowed,
    );
  }

  @Get('property-groups/:pgId/units/:unitId')
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_VIEW)
  @ApiOperation({ summary: 'Get unit detail' })
  @ApiResponse({ status: 200, description: 'Unit detail' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async findUnitById(
    @Param('unitId') unitId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.propertiesService.findUnitById(unitId, allowed);
  }

  @Patch('property-groups/:pgId/units/:unitId')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  @OrgRoles('ADMIN', 'OWNER')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_UPDATE)
  @ApiOperation({ summary: 'Update a unit (ADMIN/OWNER only)' })
  @ApiResponse({ status: 200, description: 'Updated' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({
    status: 400,
    description: 'status must be AVAILABLE, MAINTENANCE or NOT_AVAILABLE',
  })
  @ApiResponse({
    status: 409,
    description:
      'Cannot set MAINTENANCE/NOT_AVAILABLE with a pending-move-in or active lease',
  })
  async updateUnit(
    @Param('unitId') unitId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateUnitDto,
  ) {
    return this.propertiesService.updateUnit(unitId, user.sub, dto);
  }

  @Delete('property-groups/:pgId/units/:unitId')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  @OrgRoles('OWNER')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_DELETE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a unit (OWNER only)' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({
    status: 409,
    description: 'Unit OCCUPIED, or has a pending-move-in or active lease',
  })
  async deleteUnit(
    @Param('unitId') unitId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    await this.propertiesService.deleteUnit(unitId, user.sub);
  }

  // ── Bed slots ───────────────────────────────────────────────────────────
  // The inventory level v2.1 could not express: it declared SHARED_ROOM and
  // DORM unit types while enforcing one lease per unit.

  @Get('property-groups/:pgId/units/:unitId/slots')
  @UseGuards(PlanAccessGuard)
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_VIEW)
  @ApiOperation({
    summary: 'Bed slots with occupancy and the current tenant per slot',
  })
  @ApiResponse({
    status: 200,
    description: 'Slots with current lease per slot',
  })
  async findSlots(
    @Param('unitId') unitId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.unitSlotsService.findAll(unitId, allowed);
  }

  @Post('property-groups/:pgId/units/:unitId/slots')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_UPDATE)
  @ApiOperation({
    summary: 'Add bed slots (SLOTTED units only)',
    description: 'Keeps unit.capacity equal to the count of live slots.',
  })
  @ApiResponse({ status: 201, description: 'Slots created' })
  @ApiResponse({ status: 400, description: 'Unit is leased whole' })
  @ApiResponse({ status: 409, description: 'Duplicate slot label' })
  async createSlots(
    @Param('unitId') unitId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateUnitSlotsDto,
  ) {
    return this.unitSlotsService.create(unitId, user.sub, dto);
  }

  @Patch('property-groups/:pgId/units/:unitId/slots/:slotId')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  // Creating or editing inventory is an owner/admin task: it spends plan
  // capacity and changes what the organization can bill.
  @OrgRoles('OWNER', 'ADMIN')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_UPDATE)
  @ApiOperation({
    summary: 'Update a bed slot',
    description:
      'Label, per-slot rent, maintenance and the public listing flag. OCCUPIED ' +
      'and RESERVED are derived from the lease holding the bed and cannot be set.',
  })
  @ApiResponse({ status: 200, description: 'Updated' })
  @ApiResponse({ status: 409, description: 'Slot has a live lease' })
  async updateSlot(
    @Param('unitId') unitId: string,
    @Param('slotId') slotId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateUnitSlotDto,
  ) {
    return this.unitSlotsService.update(unitId, slotId, user.sub, dto);
  }

  @Delete('property-groups/:pgId/units/:unitId/slots/:slotId')
  @UseGuards(PlanAccessGuard, OrgRoleGuard)
  @OrgRoles('OWNER')
  @RequireMenu(MENU_CODES.LANDLORD_PROPERTIES)
  @RequirePermission(PERMISSION_CODES.UNIT_DELETE)
  @ApiOperation({ summary: 'Remove a bed slot (OWNER only)' })
  @ApiResponse({ status: 200, description: 'Removed' })
  @ApiResponse({ status: 409, description: 'Slot has a live lease' })
  async removeSlot(
    @Param('unitId') unitId: string,
    @Param('slotId') slotId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.unitSlotsService.remove(unitId, slotId, user.sub);
  }
}
