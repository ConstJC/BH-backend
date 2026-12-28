import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditAction, LeaseStatus } from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { checkSubscriptionLimit } from '../common/helpers/subscription-limit.helper';
import { lockOrganizationCapacity } from '../common/helpers/space-usage.helper';
import {
  assertPropertyAllowed,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import { syncUnitStatus } from '../billing/billing-run.service';
import type { CreateUnitSlotsDto } from './dto/create-unit-slots.dto';
import type { UpdateUnitSlotDto } from './dto/update-unit-slot.dto';

/**
 * Bed slots — the inventory level v2.1 could not express.
 *
 * v2.1 declared SHARED_ROOM and DORM unit types while enforcing one lease per
 * unit, so a unit that was supposed to be shared could hold exactly one
 * tenant. UNIT_SLOTS resolves that: a slotted unit's leases are per bed, and
 * `capacity` is kept equal to the count of live slots.
 *
 * Unit status is derived from the slots, never written by hand.
 */
@Injectable()
export class UnitSlotsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(unitId: string, allowed: AllowedProperties = null) {
    const unit = await this.requireSlottedUnit(unitId, { allowWhole: true });
    assertPropertyAllowed(allowed, unit.propertyId, 'Unit');

    const slots = await this.prisma.unitSlot.findMany({
      where: { unitId },
      orderBy: { slotLabel: 'asc' },
      include: {
        leases: {
          where: {
            status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
          },
          take: 1,
          select: {
            id: true,
            leaseNumber: true,
            status: true,
            startDate: true,
            endDate: true,
            moveInDate: true,
            tenant: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });

    return {
      unit: {
        id: unit.id,
        unitName: unit.unitName,
        occupancyMode: unit.occupancyMode,
        capacity: unit.capacity,
        status: unit.status,
        monthlyRent: unit.monthlyRent,
      },
      slots: slots.map(({ leases, ...slot }) => ({
        ...slot,
        currentLease: leases[0] ?? null,
      })),
    };
  }

  /**
   * Adds slots and keeps `capacity` in sync.
   *
   * Only for SLOTTED units: creating a bed on a whole unit would produce a slot
   * no lease could legally reference, since the database trigger rejects a slot
   * on a WHOLE unit.
   */
  async create(unitId: string, userId: string, dto: CreateUnitSlotsDto) {
    const unit = await this.requireSlottedUnit(unitId);

    const labels = dto.slots.map((slot) => slot.slotLabel.trim());
    const duplicates = labels.filter((label, i) => labels.indexOf(label) !== i);
    if (duplicates.length > 0) {
      throw new BadRequestException(
        `Duplicate slot labels in the request: ${[...new Set(duplicates)].join(', ')}`,
      );
    }

    const existing = await this.prisma.unitSlot.findMany({
      where: { unitId, slotLabel: { in: labels } },
      select: { slotLabel: true },
    });
    if (existing.length > 0) {
      throw new ConflictException(
        `This unit already has ${existing.map((s) => s.slotLabel).join(', ')}`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // Each added bed is a rentable space, so adding beds is a capacity
      // change and goes through the same locked check as creating a unit.
      const requested = dto.slots.length;
      await lockOrganizationCapacity(tx, unit.propertyGroupId);
      await checkSubscriptionLimit(tx, unit.propertyGroupId, 'space', {
        requested,
      });
      await checkSubscriptionLimit(
        tx,
        unit.propertyGroupId,
        'space_per_property',
        { propertyId: unit.propertyId, requested },
      );

      await tx.unitSlot.createMany({
        data: dto.slots.map((slot) => ({
          unitId,
          propertyGroupId: unit.propertyGroupId,
          slotLabel: slot.slotLabel.trim(),
          monthlyRent: slot.monthlyRent ?? null,
          isListedPublicly: slot.isListedPublicly ?? false,
        })),
      });

      // capacity must equal the count of live slots — the invariant the spec
      // states, kept here rather than trusted to the caller.
      const capacity = await tx.unitSlot.count({ where: { unitId } });
      await tx.unit.update({ where: { id: unitId }, data: { capacity } });
      await syncUnitStatus(tx, unitId);

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'unit_slots',
        recordId: unitId,
        newValues: { added: labels, capacity } as never,
      });
    });

    return this.findAll(unitId);
  }

  async update(
    unitId: string,
    slotId: string,
    userId: string,
    dto: UpdateUnitSlotDto,
  ) {
    const slot = await this.prisma.unitSlot.findFirst({
      where: { id: slotId, unitId },
    });
    if (!slot) {
      throw new NotFoundException('Bed slot not found on this unit');
    }

    // OCCUPIED and RESERVED are derived from the lease that holds the bed, so
    // they are not settable — only maintenance is a manual decision.
    if (
      dto.status &&
      dto.status !== 'AVAILABLE' &&
      dto.status !== 'MAINTENANCE'
    ) {
      throw new BadRequestException(
        'Only AVAILABLE and MAINTENANCE can be set directly. OCCUPIED and ' +
          'RESERVED follow from the lease that holds the slot.',
      );
    }

    if (dto.status === 'MAINTENANCE') {
      const live = await this.prisma.lease.count({
        where: {
          unitSlotId: slotId,
          status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
        },
      });
      if (live > 0) {
        throw new ConflictException(
          'This bed has a live lease, so it cannot be marked for maintenance. ' +
            'Terminate or cancel the lease first.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.unitSlot.update({
        where: { id: slotId },
        data: {
          ...(dto.slotLabel != null && { slotLabel: dto.slotLabel.trim() }),
          ...(dto.monthlyRent !== undefined && {
            monthlyRent: dto.monthlyRent,
          }),
          ...(dto.status != null && { status: dto.status }),
          ...(dto.isListedPublicly != null && {
            isListedPublicly: dto.isListedPublicly,
          }),
          version: { increment: 1 },
        },
      });
      await syncUnitStatus(tx, unitId);
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'unit_slots',
        recordId: slotId,
        oldValues: slot as never,
        newValues: dto as never,
      });
    });

    return this.findAll(unitId);
  }

  /** Soft-deletes a slot. Blocked while a live lease holds it. */
  async remove(unitId: string, slotId: string, userId: string) {
    const slot = await this.prisma.unitSlot.findFirst({
      where: { id: slotId, unitId },
    });
    if (!slot) {
      throw new NotFoundException('Bed slot not found on this unit');
    }

    const live = await this.prisma.lease.count({
      where: {
        unitSlotId: slotId,
        status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
      },
    });
    if (live > 0) {
      throw new ConflictException({
        code: 'SLOT_HAS_LIVE_LEASE',
        message:
          'This bed has a live lease and cannot be removed. Terminate or cancel ' +
          'the lease first.',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.unitSlot.update({
        where: { id: slotId },
        data: { deletedAt: new Date(), status: 'MAINTENANCE' },
      });

      const capacity = await tx.unitSlot.count({ where: { unitId } });
      await tx.unit.update({ where: { id: unitId }, data: { capacity } });
      await syncUnitStatus(tx, unitId);

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.DELETE,
        tableName: 'unit_slots',
        recordId: slotId,
        oldValues: slot as never,
        newValues: { capacity } as never,
      });
    });

    return this.findAll(unitId);
  }

  private async requireSlottedUnit(
    unitId: string,
    options: { allowWhole?: boolean } = {},
  ) {
    const unit = await this.prisma.unit.findUnique({
      where: { id: unitId },
      select: {
        id: true,
        unitName: true,
        propertyId: true,
        propertyGroupId: true,
        occupancyMode: true,
        capacity: true,
        status: true,
        monthlyRent: true,
      },
    });
    if (!unit) {
      throw new NotFoundException('Unit not found');
    }
    if (unit.occupancyMode !== 'SLOTTED' && !options.allowWhole) {
      throw new BadRequestException(
        `${unit.unitName} is leased whole, so it has no bed slots. Switch its ` +
          'occupancyMode to SLOTTED first.',
      );
    }
    return unit;
  }
}
