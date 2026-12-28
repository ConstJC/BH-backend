import {
  assertAllowed,
  assertPropertyAllowed,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AllocationRunStatus,
  AuditAction,
  CostSplitMode,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { staleVersion, type Actor } from './meters.service';
import { addDays, parseDay } from './utility-dates';
import type {
  CreateAccountDto,
  SetMembersDto,
  UpdateAccountDto,
} from './dto/utility.dto';

/** One priced utility per property, and which rooms it covers. */
@Injectable()
export class AccountsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(propertyId: string, allowed: AllowedProperties = null) {
    assertPropertyAllowed(allowed, propertyId);
    await this.requireProperty(propertyId);
    return this.prisma.utilityAccount.findMany({
      where: { propertyId },
      orderBy: { name: 'asc' },
      include: {
        addonCatalog: { select: { id: true, name: true, unitOfMeasure: true } },
        _count: {
          select: {
            members: { where: { effectiveUntil: null, deletedAt: null } },
          },
        },
      },
    });
  }

  async create(
    pgId: string,
    actor: Actor,
    propertyId: string,
    dto: CreateAccountDto,
  ) {
    await this.requireProperty(propertyId);
    const catalog = await this.prisma.unitAddonCatalog.findFirst({
      where: { id: dto.addonCatalogId, isActive: true },
      select: { billingType: true },
    });
    if (!catalog) throw new NotFoundException('Utility not found');
    if (catalog.billingType !== 'METERED') {
      throw new UnprocessableEntityException('This add-on is not metered');
    }

    const account = await this.prisma.utilityAccount.create({
      data: { ...dto, propertyGroupId: pgId, propertyId },
    });
    await createAuditTrail(this.prisma as never, {
      userId: actor.userId,
      action: AuditAction.INSERT,
      tableName: 'utility_accounts',
      recordId: account.id,
      newValues: account as never,
    });
    return account;
  }

  /** A policy change applies to the next draft; finalized runs keep their own. */
  async update(accountId: string, actor: Actor, dto: UpdateAccountDto) {
    const account = await this.require(accountId);
    const { version, ...changes } = dto;
    if (account.version !== version) throw staleVersion();
    const updated = await this.prisma.utilityAccount.update({
      where: { id: accountId, version },
      data: { ...changes, version: { increment: 1 } },
    });
    await createAuditTrail(this.prisma as never, {
      userId: actor.userId,
      action: AuditAction.UPDATE,
      tableName: 'utility_accounts',
      recordId: accountId,
      oldValues: account as never,
      newValues: updated as never,
    });
    return updated;
  }

  /**
   * Soft delete. Draft charges go with it and its rooms are freed; finalized
   * runs, and the invoice lines they produced, are kept.
   */
  async remove(accountId: string, actor: Actor) {
    const account = await this.require(accountId);
    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.allocationRun.updateMany({
        where: { accountId, status: AllocationRunStatus.DRAFT },
        data: { deletedAt },
      });
      await tx.utilityAccountMember.updateMany({
        where: { accountId, effectiveUntil: null },
        data: { deletedAt },
      });
      await tx.utilityAccount.update({
        where: { id: accountId },
        data: { deletedAt, isActive: false },
      });
      await createAuditTrail(tx as never, {
        userId: actor.userId,
        action: AuditAction.DELETE,
        tableName: 'utility_accounts',
        recordId: accountId,
        oldValues: account as never,
      });
    });
  }

  async members(accountId: string, allowed: AllowedProperties = null) {
    await assertAllowed.utilityAccount(this.prisma, allowed, accountId);
    await this.require(accountId);
    return this.prisma.utilityAccountMember.findMany({
      where: { accountId, effectiveUntil: null },
      include: {
        unit: { select: { id: true, unitName: true, floorNumber: true } },
      },
      orderBy: { unit: { unitName: 'asc' } },
    });
  }

  /**
   * Replaces the live membership as of a date. Rows that billing has relied on
   * are closed, not rewritten.
   */
  async setMembers(
    pgId: string,
    actor: Actor,
    accountId: string,
    dto: SetMembersDto,
  ) {
    const account = await this.require(accountId);
    const from = parseDay(dto.effectiveFrom);
    const wanted = new Map(dto.members.map((m) => [m.unitId, m]));
    if (wanted.size !== dto.members.length) {
      throw new UnprocessableEntityException('A unit is listed twice');
    }

    const units = await this.prisma.unit.findMany({
      where: { id: { in: [...wanted.keys()] }, propertyId: account.propertyId },
      select: { id: true, unitName: true },
    });
    if (units.length !== wanted.size) {
      throw new NotFoundException('Unit not found in this property');
    }

    const metered = new Set(
      (
        await this.prisma.meter.findMany({
          where: {
            unitId: { in: [...wanted.keys()] },
            addonCatalogId: account.addonCatalogId,
            removedAt: null,
          },
          select: { unitId: true },
        })
      ).map((meter) => meter.unitId),
    );
    const missing = units.filter(
      (unit) =>
        wanted.get(unit.id)!.role === 'METERED' && !metered.has(unit.id),
    );
    if (missing.length > 0) {
      throw new UnprocessableEntityException({
        code: 'SUBMETER_REQUIRED',
        message: `Add a submeter first for: ${missing.map((u) => u.unitName).join(', ')}`,
      });
    }

    const others = await this.prisma.utilityAccountMember.findMany({
      where: {
        unitId: { in: [...wanted.keys()] },
        accountId: { not: accountId },
        effectiveUntil: null,
        account: {
          addonCatalogId: account.addonCatalogId,
          deletedAt: null,
        },
      },
      select: { unit: { select: { unitName: true } } },
    });
    if (others.length > 0) {
      throw new ConflictException({
        code: 'UNIT_IN_OTHER_ACCOUNT',
        message: `Already billed by another account for this utility: ${others.map((o) => o.unit.unitName).join(', ')}`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const live = await tx.utilityAccountMember.findMany({
        where: { accountId, effectiveUntil: null },
      });

      const unchanged = new Set<string>();
      for (const row of live) {
        const next = wanted.get(row.unitId);
        const split = next?.costSplitMode ?? CostSplitMode.PER_OCCUPIED_SLOT;
        if (next && next.role === row.role && split === row.costSplitMode) {
          unchanged.add(row.unitId);
          continue;
        }
        await tx.utilityAccountMember.update({
          where: { id: row.id },
          data:
            row.effectiveFrom.getTime() >= from.getTime()
              ? { deletedAt: new Date() }
              : { effectiveUntil: addDays(from, -1) },
        });
      }

      for (const member of wanted.values()) {
        if (unchanged.has(member.unitId)) continue;
        await tx.utilityAccountMember.create({
          data: {
            propertyGroupId: pgId,
            accountId,
            unitId: member.unitId,
            role: member.role,
            costSplitMode:
              member.costSplitMode ?? CostSplitMode.PER_OCCUPIED_SLOT,
            effectiveFrom: from,
          },
        });
      }

      await createAuditTrail(tx as never, {
        userId: actor.userId,
        action: AuditAction.UPDATE,
        tableName: 'utility_account_members',
        recordId: accountId,
        oldValues: { units: live.map((row) => row.unitId) } as never,
        newValues: { units: [...wanted.keys()] } as never,
      });
    });

    return this.members(accountId);
  }

  async require(accountId: string) {
    const account = await this.prisma.utilityAccount.findFirst({
      where: { id: accountId },
    });
    if (!account) throw new NotFoundException('Utility account not found');
    return account;
  }

  private async requireProperty(propertyId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
  }
}
