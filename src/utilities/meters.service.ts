import {
  assertAllowed,
  assertPropertyAllowed,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  Prisma,
  ReadingKind,
  ReadingSource,
  ReadingStatus,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { todayInTimezone } from '../common/billing/billing-period.util';
import { PHOTO_KEY_PATTERN, StorageService } from '../storage/storage.service';
import { isoDay, parseDay } from './utility-dates';
import type {
  BatchReadingsDto,
  CreateMeterDto,
  CreateReadingDto,
  ReplaceMeterDto,
  UpdateMeterDto,
} from './dto/utility.dto';

export type Actor = { userId: string; orgRole: string };

/** How many past readings define a room's "usual" use. */
const RECENT_READINGS = 3;

export type BatchReadingResult =
  | {
      meterId: string;
      addonCatalogId: string;
      ok: true;
      readingId: string;
      usage: string;
      /** Saved, but far above this room's usual use: worth a second look. */
      highUsage: boolean;
    }
  | { meterId: string; ok: false; code: string; message: string };

/** More than double the usual use, once there is a usual to compare with. */
export function isHighUsage(usage: Prisma.Decimal, average?: string) {
  if (!average) return false;
  const usual = new Prisma.Decimal(average);
  return usual.greaterThan(0)
    ? usage.greaterThan(usual.times(2))
    : usage.greaterThan(0);
}

const Decimal = Prisma.Decimal;

/**
 * Meters and the readings taken from them. A reading is only a quantity; what it
 * costs is decided by an allocation run.
 */
@Injectable()
export class MetersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async list(propertyId: string, allowed: AllowedProperties = null) {
    assertPropertyAllowed(allowed, propertyId);
    await this.requireProperty(propertyId);
    return this.prisma.meter.findMany({
      where: { propertyId },
      orderBy: [{ removedAt: 'asc' }, { label: 'asc' }],
      include: {
        unit: { select: { id: true, unitName: true, floorNumber: true } },
        addonCatalog: {
          select: { id: true, name: true, unitOfMeasure: true },
        },
      },
    });
  }

  async create(
    pgId: string,
    actor: Actor,
    propertyId: string,
    dto: CreateMeterDto,
  ) {
    await this.requireProperty(propertyId);
    const catalog = await this.requireMeteredCatalog(dto.addonCatalogId);

    if ((dto.kind === 'SUBMETER') !== Boolean(dto.unitId)) {
      throw new UnprocessableEntityException(
        'A submeter needs a unit; main and common-area meters must not have one',
      );
    }
    if (dto.unitId) {
      const unit = await this.prisma.unit.findFirst({
        where: { id: dto.unitId, propertyId },
        select: { id: true },
      });
      if (!unit) throw new NotFoundException('Unit not found in this property');
      const live = await this.prisma.meter.findFirst({
        where: {
          unitId: dto.unitId,
          addonCatalogId: catalog.id,
          removedAt: null,
        },
        select: { id: true },
      });
      if (live) {
        throw new ConflictException({
          code: 'SUBMETER_EXISTS',
          message:
            'This unit already has a meter for this utility. Replace it instead.',
        });
      }
    }

    const installedAt = parseDay(dto.installedAt);
    await this.assertNotFuture(pgId, installedAt);

    return this.prisma.$transaction(async (tx) => {
      const meter = await tx.meter.create({
        data: {
          propertyGroupId: pgId,
          propertyId,
          unitId: dto.unitId ?? null,
          addonCatalogId: catalog.id,
          kind: dto.kind,
          label: dto.label,
          serialNumber: dto.serialNumber ?? null,
          multiplier: dto.multiplier ?? 1,
          installedAt,
        },
      });
      if (dto.initialReading !== undefined) {
        await this.insertReading(tx, pgId, actor, meter.id, {
          readingDate: installedAt,
          current: new Decimal(dto.initialReading),
          previous: new Decimal(dto.initialReading),
          kind: ReadingKind.INITIAL,
        });
      }
      await createAuditTrail(tx as never, {
        userId: actor.userId,
        action: AuditAction.INSERT,
        tableName: 'meters',
        recordId: meter.id,
        newValues: meter as never,
      });
      return meter;
    });
  }

  async update(meterId: string, actor: Actor, dto: UpdateMeterDto) {
    const meter = await this.requireMeter(meterId);
    const { version, ...changes } = dto;
    if (meter.version !== version) throw staleVersion();
    const updated = await this.prisma.meter.update({
      where: { id: meterId, version },
      data: { ...changes, version: { increment: 1 } },
    });
    await createAuditTrail(this.prisma as never, {
      userId: actor.userId,
      action: AuditAction.UPDATE,
      tableName: 'meters',
      recordId: meterId,
      oldValues: meter as never,
      newValues: updated as never,
    });
    return updated;
  }

  /** Closes the old meter and opens its successor in one transaction. */
  async replace(
    pgId: string,
    actor: Actor,
    meterId: string,
    dto: ReplaceMeterDto,
  ) {
    const old = await this.requireMeter(meterId);
    if (old.removedAt) {
      throw new ConflictException('This meter has already been removed');
    }
    const date = parseDay(dto.date);
    await this.assertNotFuture(pgId, date);
    await this.assertPhoto(pgId, actor, ReadingKind.FINAL, dto.finalPhotoKey);

    return this.prisma.$transaction(async (tx) => {
      await lockMeter(tx, meterId);
      const last = await latestReading(tx, meterId);
      if (!last) {
        throw new ConflictException(
          'This meter has no readings yet, so there is nothing to close',
        );
      }
      this.assertFollows(last, date, new Decimal(dto.finalReading));

      await this.insertReading(tx, pgId, actor, meterId, {
        readingDate: date,
        previous: last.currentReading,
        current: new Decimal(dto.finalReading),
        kind: ReadingKind.FINAL,
        photoKey: dto.finalPhotoKey,
      });
      await tx.meter.update({
        where: { id: meterId },
        data: { removedAt: date, version: { increment: 1 } },
      });
      const next = await tx.meter.create({
        data: {
          propertyGroupId: pgId,
          propertyId: old.propertyId,
          unitId: old.unitId,
          addonCatalogId: old.addonCatalogId,
          kind: old.kind,
          label: dto.label,
          serialNumber: dto.serialNumber ?? null,
          multiplier: dto.multiplier ?? old.multiplier,
          installedAt: date,
        },
      });
      await tx.meter.update({
        where: { id: meterId },
        data: { replacedByMeterId: next.id },
      });
      await this.insertReading(tx, pgId, actor, next.id, {
        readingDate: date,
        previous: new Decimal(dto.initialReading),
        current: new Decimal(dto.initialReading),
        kind: ReadingKind.INITIAL,
      });
      await createAuditTrail(tx as never, {
        userId: actor.userId,
        action: AuditAction.UPDATE,
        tableName: 'meters',
        recordId: meterId,
        oldValues: old as never,
        newValues: { replacedByMeterId: next.id } as never,
      });
      return next;
    });
  }

  async readings(meterId: string, allowed: AllowedProperties = null) {
    await assertAllowed.meter(this.prisma, allowed, meterId);
    await this.requireMeter(meterId);
    const rows = await this.prisma.utilityReading.findMany({
      where: { meterId },
      orderBy: [{ readingDate: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });
    return Promise.all(rows.map((row) => this.present(row)));
  }

  async addReading(
    pgId: string,
    actor: Actor,
    meterId: string,
    dto: CreateReadingDto,
    allowed: AllowedProperties = null,
  ) {
    await assertAllowed.meter(this.prisma, allowed, meterId);
    const meter = await this.requireMeter(meterId);
    if (meter.removedAt) {
      throw new ConflictException('This meter has been removed');
    }
    const date = parseDay(dto.readingDate);
    await this.assertNotFuture(pgId, date);
    const current = new Decimal(dto.currentReading);

    const reading = await this.prisma.$transaction(async (tx) => {
      // Two people reading one meter at once must not both chain from the
      // same previous value.
      await lockMeter(tx, meterId);
      const last = await latestReading(tx, meterId);
      const kind =
        dto.kind ?? (last ? ReadingKind.REGULAR : ReadingKind.INITIAL);

      if (kind === ReadingKind.ESTIMATE) {
        throw new UnprocessableEntityException(
          'Estimated readings are not supported yet',
        );
      }
      if ((kind === ReadingKind.INITIAL) !== !last) {
        throw new ConflictException({
          code: 'INITIAL_READING_FIRST',
          message: last
            ? 'This meter already has an initial reading'
            : 'Record the initial reading first',
        });
      }
      if (last) this.assertFollows(last, date, current);
      await this.assertPhoto(pgId, actor, kind, dto.photoKey);

      return this.insertReading(tx, pgId, actor, meterId, {
        readingDate: date,
        previous: last?.currentReading ?? current,
        current,
        kind,
        photoKey: dto.photoKey,
        notes: dto.notes,
      });
    });

    return this.present(reading);
  }

  /** Only the newest, unbilled reading: anything else would break the chain. */
  async voidReading(readingId: string, actor: Actor, reason: string) {
    const reading = await this.prisma.utilityReading.findFirst({
      where: { id: readingId },
    });
    if (!reading) throw new NotFoundException('Reading not found');

    return this.prisma.$transaction(async (tx) => {
      await lockMeter(tx, reading.meterId);
      const fresh = await tx.utilityReading.findFirstOrThrow({
        where: { id: readingId },
      });
      if (fresh.status === ReadingStatus.VOIDED) {
        throw new ConflictException('Reading is already void');
      }
      if (fresh.allocationRunId || fresh.invoiceLineId) {
        throw new ConflictException({
          code: 'READING_BILLED',
          message:
            'This reading has been billed. Void its allocation run first.',
        });
      }
      const last = await latestReading(tx, fresh.meterId);
      if (last?.id !== readingId) {
        throw new ConflictException({
          code: 'READING_NOT_LATEST',
          message: 'Only the most recent reading on a meter can be voided',
        });
      }
      const updated = await tx.utilityReading.update({
        where: { id: readingId },
        data: {
          status: ReadingStatus.VOIDED,
          notes: [fresh.notes, `Voided: ${reason}`].filter(Boolean).join('\n'),
          version: { increment: 1 },
        },
      });
      await createAuditTrail(tx as never, {
        userId: actor.userId,
        action: AuditAction.UPDATE,
        tableName: 'utility_readings',
        recordId: readingId,
        oldValues: { status: fresh.status } as never,
        newValues: { status: updated.status, reason } as never,
      });
      return updated;
    });
  }

  /** Rooms to read, in walking order: floor, then room. */
  async worklist(
    pgId: string,
    propertyId: string,
    accountId?: string,
    allowed: AllowedProperties = null,
  ) {
    assertPropertyAllowed(allowed, propertyId);
    await this.requireProperty(propertyId);
    let catalogId: string | undefined;
    if (accountId) {
      const account = await this.prisma.utilityAccount.findFirst({
        where: { id: accountId, propertyId },
        select: { addonCatalogId: true },
      });
      if (!account) throw new NotFoundException('Utility account not found');
      catalogId = account.addonCatalogId;
    }

    const meters = await this.prisma.meter.findMany({
      where: {
        propertyId,
        removedAt: null,
        ...(catalogId ? { addonCatalogId: catalogId } : {}),
      },
      include: {
        unit: { select: { id: true, unitName: true, floorNumber: true } },
        addonCatalog: { select: { id: true, name: true, unitOfMeasure: true } },
        readings: {
          where: { status: { not: ReadingStatus.VOIDED } },
          orderBy: [{ readingDate: 'desc' }, { createdAt: 'desc' }],
          take: 1,
        },
      },
    });

    const month = isoDay(await this.today(pgId)).slice(0, 7);
    const averages = await this.recentUsage(meters.map((meter) => meter.id));
    return meters
      .map(({ readings, ...meter }) => {
        const last = readings[0] ?? null;
        return {
          ...meter,
          // Typical use per reading, so a typo stands out while it is typed.
          recentUsageAverage: averages.get(meter.id) ?? null,
          // History serves signed links; the storage key never leaves here.
          lastReading: last && { ...last, photoUrl: null },
          readThisMonth: Boolean(
            last &&
            last.kind !== ReadingKind.INITIAL &&
            isoDay(last.readingDate).startsWith(month),
          ),
        };
      })
      .sort(
        (a, b) =>
          (a.unit?.floorNumber ?? 0) - (b.unit?.floorNumber ?? 0) ||
          (a.unit?.unitName ?? a.label).localeCompare(
            b.unit?.unitName ?? b.label,
            undefined,
            { numeric: true },
          ),
      );
  }

  /** Average usage of each meter's last few readings; none when it has none. */
  async recentUsage(meterIds: string[]) {
    const averages = new Map<string, string>();
    if (meterIds.length === 0) return averages;
    const rows = await this.prisma.utilityReading.findMany({
      where: {
        meterId: { in: meterIds },
        status: ReadingStatus.RECORDED,
        kind: ReadingKind.REGULAR,
      },
      orderBy: [{ readingDate: 'desc' }, { createdAt: 'desc' }],
      select: { meterId: true, previousReading: true, currentReading: true },
      take: meterIds.length * RECENT_READINGS * 2,
    });
    const usage = new Map<string, Prisma.Decimal[]>();
    for (const row of rows) {
      const list = usage.get(row.meterId) ?? [];
      if (list.length < RECENT_READINGS) {
        list.push(row.currentReading.minus(row.previousReading));
        usage.set(row.meterId, list);
      }
    }
    for (const [meterId, list] of usage) {
      averages.set(
        meterId,
        list
          .reduce((sum, value) => sum.plus(value), new Decimal(0))
          .div(list.length)
          .toDecimalPlaces(3)
          .toString(),
      );
    }
    return averages;
  }

  /**
   * Saves a table of readings taken on one date. Each row follows the same rules
   * as a single reading and succeeds or fails alone, so one typo does not lose
   * the rest. A reading far above the room's usual use is saved but flagged.
   */
  async recordBatch(
    pgId: string,
    actor: Actor,
    propertyId: string,
    dto: BatchReadingsDto,
    allowed: AllowedProperties = null,
  ): Promise<BatchReadingResult[]> {
    assertPropertyAllowed(allowed, propertyId);
    await this.requireProperty(propertyId);

    const ids = dto.readings.map((row) => row.meterId);
    if (new Set(ids).size !== ids.length) {
      throw new UnprocessableEntityException('A meter is listed twice');
    }
    const meters = await this.prisma.meter.findMany({
      where: { id: { in: ids }, propertyId },
      select: { id: true, addonCatalogId: true },
    });
    const known = new Map(meters.map((meter) => [meter.id, meter]));
    const averages = await this.recentUsage(ids);

    const results: BatchReadingResult[] = [];
    for (const row of dto.readings) {
      const meter = known.get(row.meterId);
      if (!meter) {
        results.push({
          meterId: row.meterId,
          ok: false,
          code: 'METER_NOT_FOUND',
          message: 'Meter not found in this property',
        });
        continue;
      }
      try {
        const reading = await this.addReading(
          pgId,
          actor,
          row.meterId,
          {
            readingDate: dto.readingDate,
            currentReading: row.currentReading,
            photoKey: row.photoKey,
          },
          allowed,
        );
        const average = averages.get(row.meterId);
        const usage = reading.currentReading.minus(reading.previousReading);
        results.push({
          meterId: row.meterId,
          addonCatalogId: meter.addonCatalogId,
          ok: true,
          readingId: reading.id,
          usage: usage.toString(),
          highUsage: isHighUsage(usage, average),
        });
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        const body = error.getResponse();
        const detail =
          typeof body === 'string'
            ? { message: body }
            : (body as { code?: string; message?: string | string[] });
        results.push({
          meterId: row.meterId,
          ok: false,
          code: detail.code ?? 'READING_REJECTED',
          message: [detail.message].flat().join(' ') || error.message,
        });
      }
    }
    return results;
  }

  /**
   * Opens a room's meter and its starting reading inside the caller's
   * transaction, so a whole setup grid is saved all together or not at all.
   */
  async createRoomMeterInTx(
    tx: Prisma.TransactionClient,
    pgId: string,
    actor: Actor,
    values: {
      propertyId: string;
      unitId: string;
      addonCatalogId: string;
      label: string;
      installedAt: Date;
      initialReading: string;
    },
  ) {
    const meter = await tx.meter.create({
      data: {
        propertyGroupId: pgId,
        propertyId: values.propertyId,
        unitId: values.unitId,
        addonCatalogId: values.addonCatalogId,
        kind: 'SUBMETER',
        label: values.label,
        multiplier: 1,
        installedAt: values.installedAt,
      },
    });
    const initial = new Decimal(values.initialReading);
    await this.insertReading(tx, pgId, actor, meter.id, {
      readingDate: values.installedAt,
      current: initial,
      previous: initial,
      kind: ReadingKind.INITIAL,
    });
    await createAuditTrail(tx as never, {
      userId: actor.userId,
      action: AuditAction.INSERT,
      tableName: 'meters',
      recordId: meter.id,
      newValues: meter as never,
    });
    return meter;
  }

  assertNotFutureDay(pgId: string, date: Date) {
    return this.assertNotFuture(pgId, date);
  }

  async uploadPhoto(pgId: string, file?: { buffer: Buffer }) {
    if (!file) throw new UnprocessableEntityException('No photo uploaded');
    const key = await this.storage.putImage(`${pgId}/utility`, file.buffer);
    return { key, url: await this.storage.signedUrl(key) };
  }

  private async present<T extends { photoUrl: string | null }>(row: T) {
    const { photoUrl, ...rest } = row;
    // The column holds a storage key; clients only ever see a signed link.
    return {
      ...rest,
      photoUrl:
        photoUrl && PHOTO_KEY_PATTERN.test(photoUrl)
          ? await this.storage.signedUrl(photoUrl)
          : null,
    };
  }

  private insertReading(
    tx: Prisma.TransactionClient,
    pgId: string,
    actor: Actor,
    meterId: string,
    values: {
      readingDate: Date;
      previous: Prisma.Decimal;
      current: Prisma.Decimal;
      kind: ReadingKind;
      photoKey?: string;
      notes?: string;
    },
  ) {
    return tx.utilityReading.create({
      data: {
        propertyGroupId: pgId,
        meterId,
        readingDate: values.readingDate,
        previousReading: values.previous,
        currentReading: values.current,
        kind: values.kind,
        source:
          actor.orgRole === 'OWNER' ? ReadingSource.OWNER : ReadingSource.STAFF,
        photoUrl: values.photoKey ?? null,
        notes: values.notes ?? null,
        readBy: actor.userId,
      },
    });
  }

  private assertFollows(
    last: { readingDate: Date; currentReading: Prisma.Decimal },
    date: Date,
    current: Prisma.Decimal,
  ) {
    if (date.getTime() <= last.readingDate.getTime()) {
      throw new ConflictException({
        code: 'READING_OUT_OF_ORDER',
        message: `The date must be after the last reading (${isoDay(last.readingDate)})`,
      });
    }
    if (current.lessThan(last.currentReading)) {
      throw new ConflictException({
        code: 'READING_BELOW_PREVIOUS',
        message:
          `The reading is lower than the last one (${last.currentReading.toString()}). ` +
          'If the meter was changed or rolled over, record it as a replacement.',
      });
    }
  }

  private async assertPhoto(
    pgId: string,
    actor: Actor,
    kind: ReadingKind,
    photoKey?: string,
  ) {
    if (photoKey) {
      // The prefix is the tenant boundary: a key from another organization
      // must not be attachable here.
      if (
        !PHOTO_KEY_PATTERN.test(photoKey) ||
        !photoKey.startsWith(`${pgId}/utility/`) ||
        !(await this.storage.exists(photoKey))
      ) {
        throw new UnprocessableEntityException('Unknown photo');
      }
      return;
    }
    if (actor.orgRole === 'STAFF' && kind !== ReadingKind.INITIAL) {
      throw new UnprocessableEntityException({
        code: 'PHOTO_REQUIRED',
        message: 'Attach a photo of the meter face',
      });
    }
  }

  private today(pgId: string) {
    return this.prisma.propertyGroup
      .findUniqueOrThrow({ where: { id: pgId }, select: { timezone: true } })
      .then((org) => todayInTimezone(org.timezone));
  }

  private async assertNotFuture(pgId: string, date: Date) {
    if (date.getTime() > (await this.today(pgId)).getTime()) {
      throw new UnprocessableEntityException(
        'The date cannot be in the future',
      );
    }
  }

  private async requireProperty(propertyId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
  }

  private async requireMeter(meterId: string) {
    const meter = await this.prisma.meter.findFirst({ where: { id: meterId } });
    if (!meter) throw new NotFoundException('Meter not found');
    return meter;
  }

  private async requireMeteredCatalog(id: string) {
    const catalog = await this.prisma.unitAddonCatalog.findFirst({
      where: { id, isActive: true },
      select: { id: true, billingType: true },
    });
    if (!catalog) throw new NotFoundException('Utility not found');
    if (catalog.billingType !== 'METERED') {
      throw new UnprocessableEntityException('This add-on is not metered');
    }
    return catalog;
  }
}

export function staleVersion() {
  return new ConflictException({
    code: 'STALE_VERSION',
    message: 'This record changed since you loaded it. Reload and try again.',
  });
}

async function lockMeter(tx: Prisma.TransactionClient, meterId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${meterId}))`;
}

function latestReading(tx: Prisma.TransactionClient, meterId: string) {
  return tx.utilityReading.findFirst({
    where: { meterId, status: { not: ReadingStatus.VOIDED } },
    orderBy: [{ readingDate: 'desc' }, { createdAt: 'desc' }],
  });
}
