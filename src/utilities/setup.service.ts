import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  assertPropertyAllowed,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { AuditAction, CostSplitMode } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  MetersService,
  type Actor,
  type BatchReadingResult,
} from './meters.service';
import { RunsService, type SettleResult } from './runs.service';
import { parseDay } from './utility-dates';
import type { BatchReadingsDto, SetupUtilitiesDto } from './dto/utility.dto';

export type SetupResult = {
  utilities: {
    addonCatalogId: string;
    accountId: string;
    accountCreated: boolean;
    metersCreated: number;
    roomsBilled: number;
  }[];
};

export type RecordBatchResult = {
  readings: BatchReadingResult[];
  /** What happened to the charges of each utility that was read. */
  charges: SettleResult[];
};

/**
 * The two "do it all in one go" actions of the simple workflow: set up
 * utilities for a property from one grid, and save a month of readings from one
 * table. Both use the same rules as the step-by-step screens.
 */
@Injectable()
export class UtilitySetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly meters: MetersService,
    private readonly runs: RunsService,
  ) {}

  /**
   * Creates (or reuses) one account per utility, a meter with its starting
   * reading for every room that has one, and bills those rooms. Everything is
   * saved in one transaction: a bad row saves nothing.
   */
  async setup(
    pgId: string,
    actor: Actor,
    propertyId: string,
    dto: SetupUtilitiesDto,
    allowed: AllowedProperties = null,
  ): Promise<SetupResult> {
    assertPropertyAllowed(allowed, propertyId);
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');

    const installedAt = parseDay(dto.installedAt);
    await this.meters.assertNotFutureDay(pgId, installedAt);

    const catalogIds = dto.utilities.map((u) => u.addonCatalogId);
    if (new Set(catalogIds).size !== catalogIds.length) {
      throw new UnprocessableEntityException('A utility is listed twice');
    }
    const catalogs = await this.prisma.unitAddonCatalog.findMany({
      where: { id: { in: catalogIds }, isActive: true },
      select: { id: true, name: true, billingType: true },
    });
    const catalogById = new Map(catalogs.map((c) => [c.id, c]));
    for (const id of catalogIds) {
      const catalog = catalogById.get(id);
      if (!catalog) throw new NotFoundException('Utility not found');
      if (catalog.billingType !== 'METERED') {
        throw new UnprocessableEntityException(
          `${catalog.name} is not a metered utility`,
        );
      }
    }

    const unitIds = [
      ...new Set(dto.utilities.flatMap((u) => u.rooms.map((r) => r.unitId))),
    ];
    const units = await this.prisma.unit.findMany({
      where: { id: { in: unitIds }, propertyId },
      select: { id: true, unitName: true },
    });
    if (units.length !== unitIds.length) {
      throw new NotFoundException('Unit not found in this property');
    }
    const unitName = new Map(units.map((u) => [u.id, u.unitName]));

    return this.prisma.$transaction(async (tx) => {
      const result: SetupResult = { utilities: [] };

      for (const utility of dto.utilities) {
        const catalog = catalogById.get(utility.addonCatalogId)!;
        const roomIds = utility.rooms.map((r) => r.unitId);
        if (new Set(roomIds).size !== roomIds.length) {
          throw new UnprocessableEntityException(
            `A room is listed twice for ${catalog.name}`,
          );
        }

        let account = await tx.utilityAccount.findFirst({
          where: {
            propertyId,
            addonCatalogId: catalog.id,
            isActive: true,
            deletedAt: null,
          },
        });
        const accountCreated = !account;
        if (!account) {
          account = await tx.utilityAccount.create({
            data: {
              propertyGroupId: pgId,
              propertyId,
              addonCatalogId: catalog.id,
              name: catalog.name,
              tariffRate: utility.tariffRate ?? null,
              autoFinalize: utility.autoFinalize ?? true,
            },
          });
          await createAuditTrail(tx as never, {
            userId: actor.userId,
            action: AuditAction.INSERT,
            tableName: 'utility_accounts',
            recordId: account.id,
            newValues: account as never,
          });
        } else if (utility.tariffRate && !account.tariffRate) {
          // An account that was waiting for its rate gets it now.
          account = await tx.utilityAccount.update({
            where: { id: account.id },
            data: {
              tariffRate: utility.tariffRate,
              version: { increment: 1 },
            },
          });
        }

        const taken = await tx.utilityAccountMember.findMany({
          where: {
            unitId: { in: roomIds },
            accountId: { not: account.id },
            effectiveUntil: null,
            deletedAt: null,
            account: { addonCatalogId: catalog.id, deletedAt: null },
          },
          select: { unitId: true },
        });
        if (taken.length > 0) {
          throw new ConflictException({
            code: 'UNIT_IN_OTHER_ACCOUNT',
            message: `Already billed by another account for ${catalog.name}: ${taken
              .map((t) => unitName.get(t.unitId))
              .join(', ')}`,
          });
        }

        const liveMeters = new Set(
          (
            await tx.meter.findMany({
              where: {
                unitId: { in: roomIds },
                addonCatalogId: catalog.id,
                removedAt: null,
              },
              select: { unitId: true },
            })
          ).map((m) => m.unitId),
        );
        const alreadyBilled = new Set(
          (
            await tx.utilityAccountMember.findMany({
              where: {
                accountId: account.id,
                unitId: { in: roomIds },
                effectiveUntil: null,
                deletedAt: null,
              },
              select: { unitId: true },
            })
          ).map((m) => m.unitId),
        );

        let metersCreated = 0;
        let roomsBilled = 0;
        for (const room of utility.rooms) {
          if (!liveMeters.has(room.unitId)) {
            await this.meters.createRoomMeterInTx(tx, pgId, actor, {
              propertyId,
              unitId: room.unitId,
              addonCatalogId: catalog.id,
              label: `${unitName.get(room.unitId)} ${catalog.name}`,
              installedAt,
              initialReading: room.initialReading,
            });
            metersCreated += 1;
          }
          if (!alreadyBilled.has(room.unitId)) {
            await tx.utilityAccountMember.create({
              data: {
                propertyGroupId: pgId,
                accountId: account.id,
                unitId: room.unitId,
                role: 'METERED',
                costSplitMode: CostSplitMode.PER_OCCUPIED_SLOT,
                effectiveFrom: installedAt,
              },
            });
            roomsBilled += 1;
          }
        }
        if (roomsBilled > 0) {
          await createAuditTrail(tx as never, {
            userId: actor.userId,
            action: AuditAction.UPDATE,
            tableName: 'utility_account_members',
            recordId: account.id,
            newValues: { addedUnits: roomIds } as never,
          });
        }

        result.utilities.push({
          addonCatalogId: catalog.id,
          accountId: account.id,
          accountCreated,
          metersCreated,
          roomsBilled,
        });
      }
      return result;
    });
  }

  /**
   * Saves the table of readings, then refreshes (and, where it is safe, finalizes)
   * the charges of every utility that was read.
   */
  async recordBatch(
    pgId: string,
    actor: Actor,
    propertyId: string,
    dto: BatchReadingsDto,
    allowed: AllowedProperties = null,
  ): Promise<RecordBatchResult> {
    const readings = await this.meters.recordBatch(
      pgId,
      actor,
      propertyId,
      dto,
      allowed,
    );
    const catalogIds = [
      ...new Set(readings.flatMap((r) => (r.ok ? [r.addonCatalogId] : []))),
    ];
    const charges =
      catalogIds.length > 0
        ? await this.runs.settleAfterReadings(pgId, propertyId, catalogIds)
        : [];
    return { readings, charges };
  }
}
