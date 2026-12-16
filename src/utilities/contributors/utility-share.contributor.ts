import { Injectable } from '@nestjs/common';
import { InvoiceLineType, InvoiceStatus } from '../../generated/prisma/client';
import { money } from '../../common/money/money.util';
import type {
  ContributionContext,
  InvoiceLineContributor,
  InvoiceLineDraft,
} from '../../billing/invoice-line-contributor';
import { SHARE_SOURCE_TYPE } from '../share-binding';

/**
 * Metered utility charges from finalized allocation runs. A pure per-lease
 * read: all the cross-lease arithmetic already happened in the run.
 */
@Injectable()
export class UtilityShareContributor implements InvoiceLineContributor {
  readonly name = 'utility-shares';
  readonly sourceTypes = [SHARE_SOURCE_TYPE];

  async contribute({
    lease,
    period,
    tx,
  }: ContributionContext): Promise<InvoiceLineDraft[]> {
    const shares = await tx.allocationShare.findMany({
      where: {
        leaseId: lease.id,
        disposition: 'BILL_TENANT',
        invoiceLineId: null,
        // Usage is never billed on a period that ended before it did, which
        // matters when a billing run backfills several periods at once.
        segmentEnd: { lte: period.periodEnd },
        run: { status: 'FINALIZED' },
      },
      orderBy: [{ segmentStart: 'asc' }, { id: 'asc' }],
      include: {
        run: {
          select: {
            account: {
              select: {
                addonCatalog: { select: { name: true, unitOfMeasure: true } },
              },
            },
          },
        },
      },
    });
    if (shares.length === 0) return [];

    // A share already sitting on another period's draft must not be billed a
    // second time on this one.
    const claimed = new Set(
      (
        await tx.invoiceLine.findMany({
          where: {
            sourceType: SHARE_SOURCE_TYPE,
            sourceId: { in: shares.map((share) => share.id) },
            deletedAt: null,
            invoice: {
              leaseId: lease.id,
              status: { not: InvoiceStatus.VOID },
              periodStart: { not: period.periodStart },
            },
          },
          select: { sourceId: true },
        })
      ).map((line) => line.sourceId),
    );

    const units = await tx.unit.findMany({
      where: { id: { in: shares.map((share) => share.unitId) } },
      select: { id: true, unitName: true },
    });

    return shares
      .filter((share) => !claimed.has(share.id) && share.amount.greaterThan(0))
      .map((share) => {
        const { name, unitOfMeasure } = share.run.account.addonCatalog;
        const unit = units.find((candidate) => candidate.id === share.unitId);
        return {
          lineType: InvoiceLineType.ADDON_METERED,
          description:
            `${name} · ${unit?.unitName ?? ''} · ` +
            `${share.quantity.toString()} ${unitOfMeasure ?? ''} × ` +
            `${share.unitRate.toFixed(4)} ` +
            `(${day(share.segmentStart)}–${day(share.segmentEnd)})`,
          quantity: share.quantity,
          unitRate: share.unitRate,
          amount: money(share.amount),
          sourceType: SHARE_SOURCE_TYPE,
          sourceId: share.id,
          periodStart: share.segmentStart,
          periodEnd: share.segmentEnd,
        };
      });
  }
}

function day(date: Date): string {
  return date.toLocaleDateString('en-PH', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}
