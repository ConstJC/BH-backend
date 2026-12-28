import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  propertyWhere,
  type AllowedProperties,
} from '../../common/helpers/property-access.helper';
import {
  AGING_BUCKETS,
  agingBucket,
  daysLate,
  fromCents,
  monthKey,
  recentMonthKeys,
  toCents,
  toCsv,
  type AgingKey,
  type CsvCell,
} from './reports.helpers';
import type { ReportKind } from './report-query.dto';

const RECEIVABLE_STATUSES = ['ISSUED', 'PARTIAL', 'OVERDUE'] as const;
/** Receivables list is capped so a large backlog stays a readable page. */
const RECEIVABLE_ROWS = 50;

export interface LandlordReports {
  generatedAt: string;
  currencyCode: string;
  timezone: string;
  income: {
    months: {
      month: string;
      collected: number;
      refunded: number;
      net: number;
    }[];
    byProperty: {
      propertyId: string;
      propertyName: string;
      collected: number;
      refunded: number;
      net: number;
    }[];
    totals: { collected: number; refunded: number; net: number };
  };
  occupancy: {
    properties: {
      propertyId: string;
      propertyName: string;
      spaces: number;
      occupied: number;
      vacant: number;
      unavailable: number;
      /** Occupied share of rentable spaces, 0–100. */
      rate: number;
    }[];
    totals: { spaces: number; occupied: number; vacant: number; rate: number };
  };
  receivables: {
    buckets: { key: AgingKey; label: string; count: number; amount: number }[];
    total: number;
    count: number;
    invoices: {
      id: string;
      invoiceNumber: string | null;
      tenantName: string;
      propertyName: string;
      unitName: string;
      dueDate: string | null;
      daysLate: number;
      balance: number;
    }[];
  };
}

/**
 * Read-only roll-ups for the landlord Reports page. Everything is scoped by the
 * caller's allowed properties, so a restricted member's totals only cover what
 * they may see.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async build(
    propertyGroupId: string,
    allowed: AllowedProperties,
    months = 6,
    now = new Date(),
  ): Promise<LandlordReports> {
    const group = await this.prisma.propertyGroup.findUnique({
      where: { id: propertyGroupId },
      select: { timezone: true, currencyCode: true },
    });
    if (!group) throw new NotFoundException('Organization not found');
    const timezone = group.timezone || 'UTC';

    const [income, occupancy, receivables] = await Promise.all([
      this.income(propertyGroupId, allowed, months, timezone, now),
      this.occupancy(propertyGroupId, allowed),
      this.receivables(propertyGroupId, allowed, now),
    ]);

    return {
      generatedAt: now.toISOString(),
      currencyCode: group.currencyCode,
      timezone,
      income,
      occupancy,
      receivables,
    };
  }

  private async income(
    propertyGroupId: string,
    allowed: AllowedProperties,
    months: number,
    timezone: string,
    now: Date,
  ): Promise<LandlordReports['income']> {
    const keys = recentMonthKeys(now, months, timezone);
    const [firstYear, firstMonth] = keys[0].split('-').map(Number);
    // A day of slack either side; the exact month is decided per row in the
    // organization's timezone below.
    const since = new Date(Date.UTC(firstYear, firstMonth - 1, 1) - 86_400_000);

    const [payments, refunds] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          propertyGroupId,
          deletedAt: null,
          // A fully refunded payment was still received; its refund row below
          // takes the money back out.
          status: { in: ['CONFIRMED', 'REFUNDED'] },
          receivedAt: { gte: since },
          ...propertyWhere.payment(allowed),
        },
        select: {
          amount: true,
          receivedAt: true,
          lease: {
            select: {
              unit: {
                select: {
                  propertyId: true,
                  property: { select: { propertyName: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.paymentRefund.findMany({
        where: {
          propertyGroupId,
          refundedAt: { gte: since },
          payment: { deletedAt: null, ...propertyWhere.payment(allowed) },
        },
        select: {
          amount: true,
          refundedAt: true,
          payment: {
            select: {
              lease: {
                select: {
                  unit: {
                    select: {
                      propertyId: true,
                      property: { select: { propertyName: true } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    const byMonth = new Map(
      keys.map((k) => [k, { collected: 0, refunded: 0 }]),
    );
    const byProperty = new Map<
      string,
      { name: string; collected: number; refunded: number }
    >();
    const bucketFor = (id: string, name: string) => {
      let entry = byProperty.get(id);
      if (!entry) {
        entry = { name, collected: 0, refunded: 0 };
        byProperty.set(id, entry);
      }
      return entry;
    };

    for (const payment of payments) {
      const month = byMonth.get(monthKey(payment.receivedAt, timezone));
      if (!month) continue;
      const cents = toCents(payment.amount);
      month.collected += cents;
      const unit = payment.lease.unit;
      bucketFor(unit.propertyId, unit.property.propertyName).collected += cents;
    }
    for (const refund of refunds) {
      const month = byMonth.get(monthKey(refund.refundedAt, timezone));
      if (!month) continue;
      const cents = toCents(refund.amount);
      month.refunded += cents;
      const unit = refund.payment.lease.unit;
      bucketFor(unit.propertyId, unit.property.propertyName).refunded += cents;
    }

    const monthRows = keys.map((key) => {
      const m = byMonth.get(key)!;
      return {
        month: key,
        collected: fromCents(m.collected),
        refunded: fromCents(m.refunded),
        net: fromCents(m.collected - m.refunded),
      };
    });
    const propertyRows = [...byProperty.entries()]
      .map(([propertyId, p]) => ({
        propertyId,
        propertyName: p.name,
        collected: fromCents(p.collected),
        refunded: fromCents(p.refunded),
        net: fromCents(p.collected - p.refunded),
      }))
      .sort((a, b) => b.net - a.net);

    const collected = [...byMonth.values()].reduce(
      (s, m) => s + m.collected,
      0,
    );
    const refunded = [...byMonth.values()].reduce((s, m) => s + m.refunded, 0);
    return {
      months: monthRows,
      byProperty: propertyRows,
      totals: {
        collected: fromCents(collected),
        refunded: fromCents(refunded),
        net: fromCents(collected - refunded),
      },
    };
  }

  private async occupancy(
    propertyGroupId: string,
    allowed: AllowedProperties,
  ): Promise<LandlordReports['occupancy']> {
    const properties = await this.prisma.property.findMany({
      where: {
        propertyGroupId,
        deletedAt: null,
        ...propertyWhere.property(allowed),
      },
      orderBy: { propertyName: 'asc' },
      select: {
        id: true,
        propertyName: true,
        units: {
          where: { deletedAt: null },
          select: {
            occupancyMode: true,
            status: true,
            slots: {
              where: { deletedAt: null },
              select: { status: true },
            },
          },
        },
      },
    });

    // A space is a whole unit or one bed, the same unit the plan limits use.
    // Under maintenance or switched off counts as unavailable, not vacant, so
    // the rate is not dragged down by rooms nobody can rent.
    const rows = properties.map((property) => {
      let occupied = 0;
      let vacant = 0;
      let unavailable = 0;
      const tally = (status: string) => {
        if (status === 'OCCUPIED') occupied += 1;
        else if (status === 'AVAILABLE' || status === 'RESERVED') vacant += 1;
        else unavailable += 1;
      };
      for (const unit of property.units) {
        if (unit.occupancyMode === 'SLOTTED') {
          unit.slots.forEach((slot) => tally(slot.status));
        } else {
          // Partly occupied only exists for bed units; a whole unit is either
          // taken or not.
          tally(
            unit.status === 'PARTIALLY_OCCUPIED' ? 'OCCUPIED' : unit.status,
          );
        }
      }
      const spaces = occupied + vacant + unavailable;
      const rentable = occupied + vacant;
      return {
        propertyId: property.id,
        propertyName: property.propertyName,
        spaces,
        occupied,
        vacant,
        unavailable,
        rate:
          rentable === 0 ? 0 : Math.round((occupied / rentable) * 1000) / 10,
      };
    });

    const totals = rows.reduce(
      (sum, r) => ({
        spaces: sum.spaces + r.spaces,
        occupied: sum.occupied + r.occupied,
        vacant: sum.vacant + r.vacant,
      }),
      { spaces: 0, occupied: 0, vacant: 0 },
    );
    const rentable = totals.occupied + totals.vacant;
    return {
      properties: rows,
      totals: {
        ...totals,
        rate:
          rentable === 0
            ? 0
            : Math.round((totals.occupied / rentable) * 1000) / 10,
      },
    };
  }

  private async receivables(
    propertyGroupId: string,
    allowed: AllowedProperties,
    now: Date,
  ): Promise<LandlordReports['receivables']> {
    // The balance is a generated column that only the view exposes, and the view
    // has no relation to leases, so a restricted member's reach is a lease list.
    const reachableLeaseIds =
      allowed === null
        ? null
        : (
            await this.prisma.lease.findMany({
              where: { propertyGroupId, ...propertyWhere.lease(allowed) },
              select: { id: true },
            })
          ).map((l) => l.id);

    const balances = await this.prisma.invoiceBalanceView.findMany({
      where: {
        propertyGroupId,
        status: { in: [...RECEIVABLE_STATUSES] },
        balance: { gt: 0 },
        ...(reachableLeaseIds === null
          ? {}
          : { leaseId: { in: reachableLeaseIds } }),
      },
      select: {
        id: true,
        leaseId: true,
        invoiceNumber: true,
        dueDate: true,
        balance: true,
      },
    });

    const leaseIds = [...new Set(balances.map((b) => b.leaseId))];
    const leases = leaseIds.length
      ? await this.prisma.lease.findMany({
          where: { id: { in: leaseIds } },
          select: {
            id: true,
            tenant: { select: { firstName: true, lastName: true } },
            unit: {
              select: {
                unitName: true,
                property: { select: { propertyName: true } },
              },
            },
          },
        })
      : [];
    const leaseById = new Map(leases.map((l) => [l.id, l]));

    const buckets = new Map<AgingKey, { count: number; cents: number }>(
      AGING_BUCKETS.map((b) => [b.key, { count: 0, cents: 0 }]),
    );
    const rows = balances.map((invoice) => {
      const late = daysLate(invoice.dueDate, now);
      const cents = toCents(invoice.balance);
      const bucket = buckets.get(agingBucket(late))!;
      bucket.count += 1;
      bucket.cents += cents;
      const lease = leaseById.get(invoice.leaseId);
      return {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        tenantName: lease
          ? `${lease.tenant.firstName} ${lease.tenant.lastName}`.trim()
          : '',
        propertyName: lease?.unit.property.propertyName ?? '',
        unitName: lease?.unit.unitName ?? '',
        dueDate: invoice.dueDate
          ? invoice.dueDate.toISOString().slice(0, 10)
          : null,
        daysLate: Math.max(late, 0),
        cents,
      };
    });

    // Oldest debt first, then the biggest.
    rows.sort((a, b) => b.daysLate - a.daysLate || b.cents - a.cents);

    const totalCents = rows.reduce((s, r) => s + r.cents, 0);
    return {
      buckets: AGING_BUCKETS.map((b) => ({
        key: b.key,
        label: b.label,
        count: buckets.get(b.key)!.count,
        amount: fromCents(buckets.get(b.key)!.cents),
      })),
      total: fromCents(totalCents),
      count: rows.length,
      invoices: rows.slice(0, RECEIVABLE_ROWS).map(({ cents, ...row }) => ({
        ...row,
        balance: fromCents(cents),
      })),
    };
  }

  /** One report as a CSV file, plus the name to save it under. */
  async exportCsv(
    propertyGroupId: string,
    allowed: AllowedProperties,
    kind: ReportKind,
    months: number,
  ): Promise<{ filename: string; csv: string }> {
    const report = await this.build(propertyGroupId, allowed, months);
    const stamp = report.generatedAt.slice(0, 10);

    if (kind === 'occupancy') {
      return {
        filename: `occupancy-${stamp}.csv`,
        csv: toCsv(
          [
            'Property',
            'Spaces',
            'Occupied',
            'Vacant',
            'Unavailable',
            'Occupancy %',
          ],
          report.occupancy.properties.map((p) => [
            p.propertyName,
            p.spaces,
            p.occupied,
            p.vacant,
            p.unavailable,
            p.rate,
          ]),
        ),
      };
    }

    if (kind === 'receivables') {
      const code = report.currencyCode;
      const rows: CsvCell[][] = report.receivables.invoices.map((i) => [
        i.invoiceNumber,
        i.tenantName,
        i.propertyName,
        i.unitName,
        i.dueDate,
        i.daysLate,
        i.balance,
      ]);
      return {
        filename: `receivables-${stamp}.csv`,
        csv: toCsv(
          [
            'Invoice',
            'Tenant',
            'Property',
            'Unit',
            'Due date',
            'Days late',
            `Balance (${code})`,
          ],
          rows,
        ),
      };
    }

    const code = report.currencyCode;
    return {
      filename: `income-${stamp}.csv`,
      csv: toCsv(
        ['Month', `Collected (${code})`, `Refunded (${code})`, `Net (${code})`],
        report.income.months.map((m) => [
          m.month,
          m.collected,
          m.refunded,
          m.net,
        ]),
      ),
    };
  }
}
