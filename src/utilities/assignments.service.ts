import {
  assertAllowed,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditAction } from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import type { Actor } from './meters.service';
import { addDays, parseDay } from './utility-dates';
import type {
  CreateUnitAddonDto,
  EndUnitAddonDto,
  SetOccupantCountDto,
} from './dto/utility.dto';

/** What billing needs to know about a room and the people in it. */
@Injectable()
export class AssignmentsService {
  constructor(private readonly prisma: PrismaService) {}

  async occupantCounts(leaseId: string, allowed: AllowedProperties = null) {
    await assertAllowed.lease(this.prisma, allowed, leaseId);
    await this.requireLease(leaseId);
    return this.prisma.leaseOccupantCount.findMany({
      where: { leaseId },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async setOccupantCount(
    pgId: string,
    actor: Actor,
    leaseId: string,
    dto: SetOccupantCountDto,
  ) {
    await this.requireLease(leaseId);
    const from = parseDay(dto.effectiveFrom);

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${leaseId}))`;
      const open = await tx.leaseOccupantCount.findFirst({
        where: { leaseId, effectiveUntil: null },
      });
      if (open && open.effectiveFrom.getTime() > from.getTime()) {
        throw new ConflictException(
          'The date must not be before the current headcount started',
        );
      }
      if (open && open.effectiveFrom.getTime() === from.getTime()) {
        await tx.leaseOccupantCount.update({
          where: { id: open.id },
          data: { occupantCount: dto.occupantCount },
        });
      } else {
        if (open) {
          await tx.leaseOccupantCount.update({
            where: { id: open.id },
            data: { effectiveUntil: addDays(from, -1) },
          });
        }
        await tx.leaseOccupantCount.create({
          data: {
            propertyGroupId: pgId,
            leaseId,
            occupantCount: dto.occupantCount,
            effectiveFrom: from,
          },
        });
      }
      await createAuditTrail(tx as never, {
        userId: actor.userId,
        action: AuditAction.UPDATE,
        tableName: 'lease_occupant_counts',
        recordId: leaseId,
        newValues: { ...dto } as never,
      });
    });

    return this.occupantCounts(leaseId);
  }

  async unitAddons(unitId: string, allowed: AllowedProperties = null) {
    await assertAllowed.unit(this.prisma, allowed, unitId);
    await this.requireUnit(unitId);
    return this.prisma.unitAddon.findMany({
      where: { unitId },
      orderBy: [{ effectiveFrom: 'desc' }],
      include: {
        addonCatalog: {
          select: {
            id: true,
            name: true,
            billingType: true,
            defaultRate: true,
          },
        },
      },
    });
  }

  async addUnitAddon(
    pgId: string,
    actor: Actor,
    unitId: string,
    dto: CreateUnitAddonDto,
  ) {
    await this.requireUnit(unitId);
    const catalog = await this.prisma.unitAddonCatalog.findFirst({
      where: { id: dto.addonCatalogId, isActive: true },
    });
    if (!catalog) throw new NotFoundException('Add-on not found');
    if (catalog.billingType === 'METERED') {
      throw new ConflictException({
        code: 'METERED_USES_ACCOUNTS',
        message:
          'Metered utilities are set up as utility accounts with a meter per room',
      });
    }
    if (catalog.billingFrequency && catalog.billingFrequency !== 'MONTHLY') {
      throw new UnprocessableEntityException(
        'Only monthly add-ons can be billed so far',
      );
    }
    if (dto.unitSlotId) {
      const slot = await this.prisma.unitSlot.findFirst({
        where: { id: dto.unitSlotId, unitId },
        select: { id: true },
      });
      if (!slot) throw new NotFoundException('Bed not found in this unit');
    }

    const duplicate = await this.prisma.unitAddon.findFirst({
      where: {
        unitId,
        unitSlotId: dto.unitSlotId ?? null,
        addonCatalogId: catalog.id,
        effectiveUntil: null,
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException('This add-on is already assigned');
    }

    const created = await this.prisma.unitAddon.create({
      data: {
        ...dto,
        effectiveFrom: parseDay(dto.effectiveFrom),
        unitId,
        propertyGroupId: pgId,
      },
    });
    await createAuditTrail(this.prisma as never, {
      userId: actor.userId,
      action: AuditAction.INSERT,
      tableName: 'unit_addons',
      recordId: created.id,
      newValues: created as never,
    });
    return created;
  }

  async endUnitAddon(actor: Actor, unitAddonId: string, dto: EndUnitAddonDto) {
    const addon = await this.prisma.unitAddon.findFirst({
      where: { id: unitAddonId },
    });
    if (!addon) throw new NotFoundException('Assigned add-on not found');
    const until = parseDay(dto.effectiveUntil);
    if (until < addon.effectiveFrom) {
      throw new UnprocessableEntityException(
        'The end date is before the start date',
      );
    }
    const updated = await this.prisma.unitAddon.update({
      where: { id: unitAddonId },
      data: { effectiveUntil: until, version: { increment: 1 } },
    });
    await createAuditTrail(this.prisma as never, {
      userId: actor.userId,
      action: AuditAction.UPDATE,
      tableName: 'unit_addons',
      recordId: unitAddonId,
      oldValues: addon as never,
      newValues: updated as never,
    });
    return updated;
  }

  private async requireLease(leaseId: string) {
    const lease = await this.prisma.lease.findFirst({
      where: { id: leaseId },
      select: { id: true },
    });
    if (!lease) throw new NotFoundException('Lease not found');
  }

  private async requireUnit(unitId: string) {
    const unit = await this.prisma.unit.findFirst({
      where: { id: unitId },
      select: { id: true },
    });
    if (!unit) throw new NotFoundException('Unit not found');
  }
}
