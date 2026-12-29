import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  LeaseStatus,
  Prisma,
  UnitStatus,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { checkSubscriptionLimit } from '../common/helpers/subscription-limit.helper';
import { lockOrganizationCapacity } from '../common/helpers/space-usage.helper';
import {
  assertPropertyAllowed,
  propertyWhere,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import { syncUnitStatus } from '../billing/billing-run.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';
import { CreateUnitDto } from './dto/create-unit.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import { PaginationDto, PaginationMeta } from '../common/dto/pagination.dto';
import { StorageService } from '../storage/storage.service';
import { countSpaces } from '../common/helpers/space-usage.helper';
import { vacantSinceOf } from './vacancy.util';

@Injectable()
export class PropertiesService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
  ) {}

  async createProperty(pgId: string, userId: string, dto: CreatePropertyDto) {
    // Check and insert share one transaction behind a per-organization lock,
    // so two simultaneous requests cannot both slip under the limit.
    const property = await this.prisma.$transaction(async (tx) => {
      await lockOrganizationCapacity(tx, pgId);
      await checkSubscriptionLimit(tx, pgId, 'property');
      return tx.property.create({
        data: {
          propertyGroupId: pgId,
          propertyType: dto.propertyType,
          propertyName: dto.propertyName,
          addressLine: dto.addressLine,
          city: dto.city,
          province: dto.province ?? undefined,
          postalCode: dto.postalCode ?? undefined,
        },
      });
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.INSERT,
      tableName: 'properties',
      recordId: property.id,
      newValues: property as unknown as Prisma.InputJsonValue,
    });
    return property;
  }

  async findAllProperties(
    pgId: string,
    pagination: PaginationDto,
    allowed: AllowedProperties = null,
  ) {
    const { page = 1, limit = 20 } = pagination;
    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.prisma.property.findMany({
        where: {
          propertyGroupId: pgId,
          deletedAt: null,
          ...propertyWhere.property(allowed),
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.property.count({
        where: {
          propertyGroupId: pgId,
          deletedAt: null,
          ...propertyWhere.property(allowed),
        },
      }),
    ]);
    const unitCounts = await Promise.all(
      items.map(async (p) => {
        const groups = await this.prisma.unit.groupBy({
          by: ['status'],
          where: { propertyId: p.id, deletedAt: null },
          _count: true,
        });
        const total = groups.reduce((s, g) => s + g._count, 0);
        const occupied =
          groups.find((g) => g.status === 'OCCUPIED')?._count ?? 0;
        const available =
          groups.find((g) => g.status === 'AVAILABLE')?._count ?? 0;
        const maintenance =
          groups.find((g) => g.status === 'MAINTENANCE')?._count ?? 0;
        return { total, occupied, available, maintenance };
      }),
    );
    // The plan's limits count spaces (whole units plus bed slots), not units.
    const spaceCounts = await Promise.all(
      items.map((p) => countSpaces(this.prisma, pgId, p.id)),
    );
    const data = items.map((p, i) => ({
      ...p,
      _count: { units: unitCounts[i].total },
      spaceCount: spaceCounts[i],
      unitCount: unitCounts[i],
    }));
    const meta: PaginationMeta = { page, limit, total };
    return { data, meta };
  }

  async findPropertyById(
    pgId: string,
    propertyId: string,
    allowed: AllowedProperties = null,
  ) {
    assertPropertyAllowed(allowed, propertyId);
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, propertyGroupId: pgId, deletedAt: null },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }

    const units = await this.prisma.unit.findMany({
      where: { propertyId, deletedAt: null },
      select: { status: true },
    });

    return {
      ...property,
      _count: { units: units.length },
      spaceCount: await countSpaces(this.prisma, pgId, propertyId),
      unitCount: {
        total: units.length,
        occupied: units.filter((u) => u.status === 'OCCUPIED').length,
        available: units.filter((u) => u.status === 'AVAILABLE').length,
        maintenance: units.filter((u) => u.status === 'MAINTENANCE').length,
      },
    };
  }

  async updateProperty(
    pgId: string,
    propertyId: string,
    userId: string,
    dto: UpdatePropertyDto,
  ) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, propertyGroupId: pgId, deletedAt: null },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    const oldValues = { ...property };
    const updated = await this.prisma.property.update({
      where: { id: propertyId },
      data: {
        ...(dto.propertyType != null && { propertyType: dto.propertyType }),
        ...(dto.propertyName != null && { propertyName: dto.propertyName }),
        ...(dto.addressLine != null && { addressLine: dto.addressLine }),
        ...(dto.city != null && { city: dto.city }),
        ...(dto.province != null && { province: dto.province }),
        ...(dto.postalCode != null && { postalCode: dto.postalCode }),
      },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'properties',
      recordId: propertyId,
      oldValues: oldValues,
      newValues: updated as unknown as Prisma.InputJsonValue,
    });
    return updated;
  }

  async setPropertyImage(
    pgId: string,
    propertyId: string,
    userId: string,
    file: Express.Multer.File,
  ) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, propertyGroupId: pgId, deletedAt: null },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    const imageUrl = await this.storage.putPublicImage(
      'properties',
      file.buffer,
    );
    const updated = await this.prisma.property.update({
      where: { id: propertyId },
      data: { imageUrl },
    });
    if (property.imageUrl) {
      await this.storage.deletePublicImage(property.imageUrl);
    }
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'properties',
      recordId: propertyId,
      oldValues: { imageUrl: property.imageUrl },
      newValues: { imageUrl },
    });
    return updated;
  }

  async removePropertyImage(pgId: string, propertyId: string, userId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, propertyGroupId: pgId, deletedAt: null },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    const updated = await this.prisma.property.update({
      where: { id: propertyId },
      data: { imageUrl: null },
    });
    if (property.imageUrl) {
      await this.storage.deletePublicImage(property.imageUrl);
    }
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'properties',
      recordId: propertyId,
      oldValues: { imageUrl: property.imageUrl },
      newValues: { imageUrl: null },
    });
    return updated;
  }

  async deleteProperty(pgId: string, propertyId: string, userId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, propertyGroupId: pgId, deletedAt: null },
      include: { units: { where: { deletedAt: null }, take: 1 } },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    const occupiedUnit = await this.prisma.unit.findFirst({
      where: { propertyId, deletedAt: null, status: 'OCCUPIED' },
    });
    if (occupiedUnit) {
      throw new ConflictException('Cannot delete property with OCCUPIED units');
    }
    const activeLease = await this.prisma.lease.findFirst({
      where: { unit: { propertyId }, status: 'ACTIVE', deletedAt: null },
    });
    if (activeLease) {
      throw new ConflictException(
        'Cannot delete property with units that have ACTIVE leases',
      );
    }
    await this.prisma.property.update({
      where: { id: propertyId },
      data: { deletedAt: new Date() },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.DELETE,
      tableName: 'properties',
      recordId: propertyId,
      oldValues: property as unknown as Prisma.InputJsonValue,
    });
  }

  async createUnit(propertyId: string, userId: string, dto: CreateUnitDto) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, deletedAt: null },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    const occupancyMode = dto.occupancyMode ?? 'WHOLE';
    // capacity must equal the count of live slots, so a WHOLE unit is always 1
    // and a SLOTTED unit gets exactly `capacity` slots created alongside it.
    const capacity =
      occupancyMode === 'SLOTTED' ? Math.max(1, dto.capacity ?? 1) : 1;
    // A slotted unit is not a space itself; each of its beds is. Checking one
    // would let a six-bed room straddle the limit.
    const requested = capacity;

    const unit = await this.prisma.$transaction(async (tx) => {
      await lockOrganizationCapacity(tx, property.propertyGroupId);
      await checkSubscriptionLimit(tx, property.propertyGroupId, 'space', {
        requested,
      });
      await checkSubscriptionLimit(
        tx,
        property.propertyGroupId,
        'space_per_property',
        { propertyId, requested },
      );
      return tx.unit.create({
        data: {
          propertyId,
          // Scope is denormalized onto the unit so the Prisma extension can
          // filter without joining through the property.
          propertyGroupId: property.propertyGroupId,
          unitType: dto.unitType,
          unitName: dto.unitName,
          monthlyRent: dto.monthlyRent,
          floorNumber: dto.floorNumber ?? undefined,
          maxOccupants: dto.maxOccupants ?? undefined,
          occupancyMode,
          capacity,
          status: 'AVAILABLE',
          metadata: dto.metadata as Prisma.InputJsonObject | undefined,
          slots:
            occupancyMode === 'SLOTTED'
              ? {
                  create: Array.from({ length: capacity }, (_, index) => ({
                    propertyGroupId: property.propertyGroupId,
                    slotLabel: `Bed ${index + 1}`,
                  })),
                }
              : undefined,
        },
      });
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.INSERT,
      tableName: 'units',
      recordId: unit.id,
      newValues: unit as unknown as Prisma.InputJsonValue,
    });
    return unit;
  }

  /**
   * Bed slots as a list row needs them: enough to render occupancy and to let
   * the lease wizard pick a free bed, without the addon and document graph the
   * detail view pulls.
   *
   * A slot is taken by a PENDING_MOVE_IN lease as much as by an ACTIVE one —
   * a committed lease holds its bed before anyone moves in.
   */
  private static readonly LIST_SLOT_INCLUDE = {
    orderBy: { slotLabel: 'asc' },
    select: {
      id: true,
      unitId: true,
      slotLabel: true,
      monthlyRent: true,
      status: true,
      isListedPublicly: true,
      leases: {
        where: { status: { in: ['PENDING_MOVE_IN', 'ACTIVE'] } },
        take: 1,
        select: {
          id: true,
          leaseNumber: true,
          status: true,
          tenant: { select: { id: true, firstName: true, lastName: true } },
        },
      },
    },
  } satisfies Prisma.Unit$slotsArgs;

  /** Flattens each slot's at-most-one live lease into `currentLease`. */
  private static withCurrentLease<T extends { slots: { leases: unknown[] }[] }>(
    unit: T,
  ) {
    return {
      ...unit,
      slots: unit.slots.map(({ leases, ...slot }) => ({
        ...slot,
        currentLease: leases[0] ?? null,
      })),
    };
  }

  async findUnitsByProperty(
    propertyId: string,
    pagination: PaginationDto,
    status?: string,
    allowed: AllowedProperties = null,
  ) {
    assertPropertyAllowed(allowed, propertyId);
    const { page = 1, limit = 20 } = pagination;
    const skip = (page - 1) * limit;
    const where: Prisma.UnitWhereInput = { propertyId, deletedAt: null };
    if (status) where.status = status as UnitStatus;
    const [items, total] = await Promise.all([
      this.prisma.unit.findMany({
        where,
        skip,
        take: limit,
        orderBy: { unitName: 'asc' },
        include: {
          slots: PropertiesService.LIST_SLOT_INCLUDE,
          leases: {
            where: { status: 'ACTIVE', deletedAt: null },
            take: 1,
            include: {
              tenant: { select: { firstName: true, lastName: true } },
            },
          },
        },
      }),
      this.prisma.unit.count({ where }),
    ]);
    const data = items.map((u) => {
      const { leases, ...rest } = u;
      const activeTenantName =
        leases?.[0]?.tenant &&
        `${leases[0].tenant.firstName} ${leases[0].tenant.lastName}`.trim();
      const row = { ...rest, activeTenantName: activeTenantName || undefined };
      return PropertiesService.withCurrentLease(row);
    });
    const meta: PaginationMeta = { page, limit, total };
    return { data: await this.withVacantSince(data), meta };
  }

  async findUnitsByPropertyGroup(
    pgId: string,
    pagination: PaginationDto,
    status?: string,
    allowed: AllowedProperties = null,
  ) {
    const { page = 1, limit = 20 } = pagination;
    const skip = (page - 1) * limit;
    const where: Prisma.UnitWhereInput = {
      property: { propertyGroupId: pgId, deletedAt: null },
      deletedAt: null,
      ...propertyWhere.unit(allowed),
    };
    if (status) where.status = status as UnitStatus;

    const [items, total] = await Promise.all([
      this.prisma.unit.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ property: { propertyName: 'asc' } }, { unitName: 'asc' }],
        include: {
          property: { select: { id: true, propertyName: true } },
          slots: PropertiesService.LIST_SLOT_INCLUDE,
          leases: {
            where: { status: 'ACTIVE', deletedAt: null },
            take: 1,
            include: {
              tenant: { select: { firstName: true, lastName: true } },
            },
          },
        },
      }),
      this.prisma.unit.count({ where }),
    ]);

    const data = items.map((u) => {
      const { leases, ...rest } = u;
      const activeTenantName =
        leases?.[0]?.tenant &&
        `${leases[0].tenant.firstName} ${leases[0].tenant.lastName}`.trim();
      const row = { ...rest, activeTenantName: activeTenantName || undefined };
      return PropertiesService.withCurrentLease(row);
    });

    const meta: PaginationMeta = { page, limit, total };
    return { data: await this.withVacantSince(data), meta };
  }

  /**
   * Adds `vacantSince` to the rows that are empty right now (status AVAILABLE),
   * from one query for the whole page. Other rows carry null.
   */
  private async withVacantSince<
    T extends { id: string; status: UnitStatus; createdAt: Date },
  >(rows: T[]): Promise<Array<T & { vacantSince: Date | null }>> {
    const empty = rows.filter((row) => row.status === UnitStatus.AVAILABLE);
    const byUnit = new Map<
      string,
      Array<{
        moveOutDate: Date | null;
        terminatedAt: Date | null;
        endDate: Date | null;
      }>
    >();
    if (empty.length > 0) {
      const ended = await this.prisma.lease.findMany({
        where: {
          unitId: { in: empty.map((row) => row.id) },
          status: {
            in: [
              LeaseStatus.EXPIRED,
              LeaseStatus.TERMINATED,
              LeaseStatus.CLOSED,
            ],
          },
          deletedAt: null,
        },
        select: {
          unitId: true,
          moveOutDate: true,
          terminatedAt: true,
          endDate: true,
        },
      });
      for (const lease of ended) {
        const list = byUnit.get(lease.unitId) ?? [];
        list.push(lease);
        byUnit.set(lease.unitId, list);
      }
    }
    // A unit set back to AVAILABLE after maintenance or "not available" is
    // lettable from that day, not from its last tenant's move-out.
    const returned = new Map<string, Date>();
    if (empty.length > 0) {
      const audits = await this.prisma.auditTrail.findMany({
        where: {
          tableName: 'units',
          action: AuditAction.UPDATE,
          recordId: { in: empty.map((row) => row.id) },
          newValues: { path: ['status'], equals: UnitStatus.AVAILABLE },
          OR: [
            { oldValues: { path: ['status'], equals: UnitStatus.MAINTENANCE } },
            {
              oldValues: { path: ['status'], equals: UnitStatus.NOT_AVAILABLE },
            },
          ],
        },
        select: { recordId: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
      for (const audit of audits) {
        if (!returned.has(audit.recordId)) {
          returned.set(audit.recordId, audit.createdAt);
        }
      }
    }
    return rows.map((row) => ({
      ...row,
      vacantSince:
        row.status === UnitStatus.AVAILABLE
          ? vacantSinceOf(
              row.createdAt,
              byUnit.get(row.id) ?? [],
              returned.get(row.id) ?? null,
            )
          : null,
    }));
  }

  async findUnitById(unitId: string, allowed: AllowedProperties = null) {
    const unit = await this.prisma.unit.findUnique({
      where: { id: unitId },
      include: {
        property: { select: { id: true, propertyName: true } },
        // Bed slots with the tenant currently in each one, so a boarding-house
        // unit can be rendered without a query per bed.
        slots: {
          orderBy: { slotLabel: 'asc' },
          include: {
            leases: {
              where: { status: { in: ['PENDING_MOVE_IN', 'ACTIVE'] } },
              take: 1,
              select: {
                id: true,
                leaseNumber: true,
                status: true,
                startDate: true,
                endDate: true,
                tenant: {
                  select: { id: true, firstName: true, lastName: true },
                },
              },
            },
          },
        },
        // Live leases, not just ACTIVE: a committed lease holds the unit too.
        leases: {
          where: { status: { in: ['PENDING_MOVE_IN', 'ACTIVE'] } },
          include: {
            tenant: { select: { id: true, firstName: true, lastName: true } },
            unitSlot: { select: { id: true, slotLabel: true } },
          },
        },
        unitAddons: {
          where: {
            OR: [
              { effectiveUntil: null },
              { effectiveUntil: { gte: new Date() } },
            ],
          },
          include: {
            addonCatalog: {
              select: {
                id: true,
                name: true,
                category: true,
                billingType: true,
                unitOfMeasure: true,
              },
            },
          },
        },
      },
    });
    if (!unit) {
      throw new NotFoundException('Unit not found');
    }
    assertPropertyAllowed(allowed, unit.propertyId, 'Unit');

    return {
      ...unit,
      slots: unit.slots.map(({ leases, ...slot }) => ({
        ...slot,
        currentLease: leases[0] ?? null,
      })),
    };
  }

  async updateUnit(unitId: string, userId: string, dto: UpdateUnitDto) {
    const unit = await this.prisma.unit.findFirst({
      where: { id: unitId, deletedAt: null },
      include: { property: true },
    });
    if (!unit) {
      throw new NotFoundException('Unit not found');
    }
    // OCCUPIED, RESERVED and PARTIALLY_OCCUPIED follow from live leases (and,
    // for SLOTTED units, bed occupancy) — only taking a unit out of service,
    // or clearing that back to AVAILABLE, is a manual decision.
    if (
      dto.status &&
      dto.status !== 'AVAILABLE' &&
      dto.status !== 'MAINTENANCE' &&
      dto.status !== 'NOT_AVAILABLE'
    ) {
      throw new BadRequestException(
        'Only AVAILABLE, MAINTENANCE and NOT_AVAILABLE can be set directly. ' +
          'OCCUPIED, RESERVED and PARTIALLY_OCCUPIED follow from the unit’s leases.',
      );
    }
    if (dto.status === 'MAINTENANCE' || dto.status === 'NOT_AVAILABLE') {
      const liveLease = await this.prisma.lease.findFirst({
        where: {
          unitId,
          status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
          deletedAt: null,
        },
      });
      if (liveLease) {
        throw new ConflictException(
          'Cannot set unit to MAINTENANCE/NOT_AVAILABLE while it has a ' +
            'pending-move-in or active lease',
        );
      }
    }
    const oldValues = { ...unit };
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.unit.update({
        where: { id: unitId },
        data: {
          ...(dto.unitType != null && { unitType: dto.unitType }),
          ...(dto.unitName != null && { unitName: dto.unitName }),
          ...(dto.monthlyRent != null && { monthlyRent: dto.monthlyRent }),
          ...(dto.floorNumber != null && { floorNumber: dto.floorNumber }),
          ...(dto.maxOccupants != null && { maxOccupants: dto.maxOccupants }),
          ...(dto.status != null && { status: dto.status }),
          ...(dto.metadata != null && {
            metadata: dto.metadata as Prisma.InputJsonObject,
          }),
        },
      });
      // A hand-set AVAILABLE only ever means "clear the override" — the true
      // state still comes from live leases (and slots), so re-derive it now
      // rather than trusting the literal value the caller sent.
      await syncUnitStatus(tx, unitId);
      return tx.unit.findUniqueOrThrow({ where: { id: unitId } });
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'units',
      recordId: unitId,
      oldValues: oldValues,
      newValues: updated as unknown as Prisma.InputJsonValue,
    });
    return updated;
  }

  async deleteUnit(unitId: string, userId: string) {
    const unit = await this.prisma.unit.findFirst({
      where: { id: unitId, deletedAt: null },
    });
    if (!unit) {
      throw new NotFoundException('Unit not found');
    }
    if (unit.status === 'OCCUPIED') {
      throw new ConflictException('Cannot delete OCCUPIED unit');
    }
    const liveLease = await this.prisma.lease.findFirst({
      where: {
        unitId,
        status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
        deletedAt: null,
      },
    });
    if (liveLease) {
      throw new ConflictException(
        'Cannot delete unit with a pending-move-in or active lease',
      );
    }
    await this.prisma.unit.update({
      where: { id: unitId },
      data: { deletedAt: new Date() },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.DELETE,
      tableName: 'units',
      recordId: unitId,
      oldValues: unit as unknown as Prisma.InputJsonValue,
    });
  }
}
