import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AddonBillingType, AuditAction } from '../generated/prisma/client';
import type { Prisma } from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { runAsSystem } from '../common/scope/org-scope.context';
import type { PaginationMeta } from '../common/dto/pagination.dto';
import type { CreateAddonCatalogDto } from './dto/create-addon-catalog.dto';
import type { UpdateAddonCatalogDto } from './dto/update-addon-catalog.dto';
import type { ListAddonCatalogQueryDto } from './dto/list-addon-catalog-query.dto';

/**
 * The add-on catalog: what a unit can be charged for beyond rent.
 *
 * One table serves two audiences. A row with `propertyGroupId = NULL` is
 * platform-wide — Electricity, Water, WiFi, defined once by a system admin and
 * visible to every organization. A row with an org id is that landlord's own.
 * The org endpoints read both and write only their own; the admin endpoints
 * own the platform rows.
 *
 * That split is the whole reason the model is classified SHARED in the scope
 * extension: a STRICT model would hide the platform rows from every tenant of
 * the system, and a global one would let any landlord edit them.
 */
@Injectable()
export class AddonCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * METERED bills a rate against a reading, so it is the only kind with units —
   * and it is meaningless without them. Both halves are enforced here rather
   * than only in the browser: a metered add-on with no unit produces invoice
   * lines nobody can check, and a flat fee with one is a contradiction.
   */
  private assertCoherent(
    billingType: AddonBillingType | undefined,
    unitOfMeasure: string | undefined | null,
  ) {
    if (!billingType) return;
    const metered = billingType === AddonBillingType.METERED;
    if (!metered && unitOfMeasure) {
      throw new ConflictException({
        code: 'ADDON_UNIT_OF_MEASURE_NOT_METERED',
        message:
          `A ${billingType} add-on is billed as an amount, not against a ` +
          'reading, so it cannot carry a unit of measure.',
      });
    }
    if (metered && !unitOfMeasure) {
      throw new ConflictException({
        code: 'ADDON_UNIT_OF_MEASURE_REQUIRED',
        message:
          'A METERED add-on bills a rate against a reading, so it needs a ' +
          'unit of measure — kWh, cubic_meter, kg, load.',
      });
    }
  }

  private where(
    pgId: string | null,
    query: ListAddonCatalogQueryDto,
    activeByDefault: boolean,
  ): Prisma.UnitAddonCatalogWhereInput {
    const where: Prisma.UnitAddonCatalogWhereInput = { deletedAt: null };
    if (query.category) where.category = query.category;
    if (query.billingType) where.billingType = query.billingType;
    if (query.isActive !== undefined) {
      where.isActive = query.isActive === 'true';
    } else if (activeByDefault) {
      where.isActive = true;
    }
    // The org view is scoped by the extension; the admin view is platform-only.
    if (pgId === null) where.propertyGroupId = null;
    return where;
  }

  private async list(
    pgId: string | null,
    query: ListAddonCatalogQueryDto,
    activeByDefault: boolean,
  ) {
    const { page = 1, limit = 20 } = query;
    const where = this.where(pgId, query, activeByDefault);
    const [items, total] = await Promise.all([
      this.prisma.unitAddonCatalog.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        // Platform entries first, then the org's own, each alphabetical: the
        // shared definitions are what a landlord is usually looking for.
        // `nulls: 'first'` is load-bearing — Postgres sorts NULLs last on ASC,
        // so the platform rows would otherwise land at the bottom.
        orderBy: [
          { propertyGroupId: { sort: 'asc', nulls: 'first' } },
          { name: 'asc' },
        ],
      }),
      this.prisma.unitAddonCatalog.count({ where }),
    ]);
    const meta: PaginationMeta = { page, limit, total };
    return {
      data: items.map((item) => ({
        ...item,
        isPlatform: item.propertyGroupId === null,
      })),
      meta,
    };
  }

  /**
   * Platform entries plus this organization's own, active only by default.
   *
   * This is a picker: a landlord assigning a charge should not be offered a
   * retired one. Pass isActive=false to see what has been retired.
   */
  findAllForOrg(pgId: string, query: ListAddonCatalogQueryDto) {
    return this.list(pgId, query, true);
  }

  /**
   * Platform entries only, retired ones included.
   *
   * This is the management view — hiding retired entries by default would make
   * a retired one unreachable, and so unrestorable.
   */
  findAllForPlatform(query: ListAddonCatalogQueryDto) {
    return runAsSystem('admin reads the platform add-on catalog', () =>
      this.list(null, query, false),
    );
  }

  private async findOwned(catalogId: string, pgId: string | null) {
    const entry = await this.prisma.unitAddonCatalog.findFirst({
      where: { id: catalogId, deletedAt: null },
    });
    if (!entry) throw new NotFoundException('Add-on not found');
    if (entry.propertyGroupId !== pgId) {
      // A landlord may read a platform entry but never change one, and no org
      // may touch another org's. 403 rather than 404: for the org case the
      // scope extension has already hidden anything they should not see.
      throw new ForbiddenException({
        code: 'ADDON_NOT_OWNED',
        message:
          entry.propertyGroupId === null
            ? 'This is a platform add-on. Only a system administrator can change it.'
            : 'This add-on belongs to another organization.',
      });
    }
    return entry;
  }

  async createForOrg(pgId: string, userId: string, dto: CreateAddonCatalogDto) {
    this.assertCoherent(dto.billingType, dto.unitOfMeasure);
    const created = await this.prisma.unitAddonCatalog.create({
      data: { ...dto, propertyGroupId: pgId },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.INSERT,
      tableName: 'unit_addon_catalog',
      recordId: created.id,
      newValues: created as unknown as Prisma.InputJsonValue,
    });
    return created;
  }

  async createForPlatform(userId: string, dto: CreateAddonCatalogDto) {
    this.assertCoherent(dto.billingType, dto.unitOfMeasure);
    return runAsSystem('admin creates a platform add-on', async () => {
      const created = await this.prisma.unitAddonCatalog.create({
        data: { ...dto, propertyGroupId: null },
      });
      await createAuditTrail(this.prisma, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'unit_addon_catalog',
        recordId: created.id,
        newValues: created as unknown as Prisma.InputJsonValue,
      });
      return created;
    });
  }

  private async applyUpdate(
    catalogId: string,
    pgId: string | null,
    userId: string,
    dto: UpdateAddonCatalogDto,
  ) {
    const existing = await this.findOwned(catalogId, pgId);
    this.assertCoherent(
      dto.billingType ?? existing.billingType,
      dto.unitOfMeasure ?? existing.unitOfMeasure,
    );
    const updated = await this.prisma.unitAddonCatalog.update({
      where: { id: catalogId },
      data: dto,
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'unit_addon_catalog',
      recordId: catalogId,
      oldValues: existing as unknown as Prisma.InputJsonValue,
      newValues: updated as unknown as Prisma.InputJsonValue,
    });
    return updated;
  }

  updateForOrg(
    pgId: string,
    catalogId: string,
    userId: string,
    dto: UpdateAddonCatalogDto,
  ) {
    return this.applyUpdate(catalogId, pgId, userId, dto);
  }

  updateForPlatform(
    catalogId: string,
    userId: string,
    dto: UpdateAddonCatalogDto,
  ) {
    return runAsSystem('admin updates a platform add-on', () =>
      this.applyUpdate(catalogId, null, userId, dto),
    );
  }
}
