import { Injectable } from '@nestjs/common';
import { InvoiceLineType } from '../../generated/prisma/client';
import { money, round, ZERO, type Money } from '../../common/money/money.util';
import type {
  ContributionContext,
  InvoiceLineContributor,
  InvoiceLineDraft,
} from '../invoice-line-contributor';

export const ADVANCE_CREDIT_SOURCE_TYPE = 'advance_rent_credit';
/** The deposit and advance invoice written when a lease is committed. */
export const LEASE_COMMIT_SOURCE_TYPE = 'lease_commit';

/**
 * How much of the advance rent this invoice absorbs.
 *
 * The advance is a sum of money (rent x months) the tenant already paid. Each
 * rent invoice, starting with the first, takes as much of it as it charges for
 * rent until it runs out. A prorated first month therefore uses less than a
 * full month, and the rest carries into the next invoice.
 *
 * Pure so the arithmetic can be tested without a database.
 */
export function advanceCredit(params: {
  rentCharged: Money;
  advanceTotal: Money;
  alreadyApplied: Money;
}): Money {
  const remaining = params.advanceTotal.minus(params.alreadyApplied);
  if (
    remaining.lessThanOrEqualTo(0) ||
    params.rentCharged.lessThanOrEqualTo(0)
  ) {
    return ZERO;
  }
  return round(
    params.rentCharged.lessThan(remaining) ? params.rentCharged : remaining,
  );
}

/**
 * Puts the advance rent the tenant paid at commit to use.
 *
 * Without it the advance sat on its own invoice and the first rent invoices
 * charged the tenant again for the same months. This adds a negative line to
 * each of the first rent invoices until the advance is used up, so the tenant
 * pays nothing twice. The deposit is not touched; it is held until move-out.
 *
 * The credit applies whether or not the advance invoice has been paid yet:
 * either way the tenant owes that money once, and an unpaid advance invoice
 * stays visible as a balance. A voided advance invoice (a cancelled commit)
 * grants no credit.
 */
@Injectable()
export class AdvanceRentContributor implements InvoiceLineContributor {
  readonly name = 'advance-rent';
  readonly sourceTypes = [ADVANCE_CREDIT_SOURCE_TYPE];

  async contribute(context: ContributionContext): Promise<InvoiceLineDraft[]> {
    const { lease, period, tx, drafts = [] } = context;

    const rentCharged = drafts
      .filter(
        (d) =>
          d.lineType === InvoiceLineType.RENT ||
          d.lineType === InvoiceLineType.PRORATED_RENT,
      )
      .reduce<Money>((sum, d) => sum.plus(d.amount), ZERO);
    if (rentCharged.lessThanOrEqualTo(0)) return [];

    const advance = await tx.invoiceLine.aggregate({
      where: {
        sourceType: LEASE_COMMIT_SOURCE_TYPE,
        sourceId: lease.id,
        lineType: InvoiceLineType.ADVANCE_RENT,
        invoice: { status: { not: 'VOID' } },
      },
      _sum: { amount: true },
    });
    const advanceTotal = money(advance._sum.amount ?? 0);
    if (advanceTotal.lessThanOrEqualTo(0)) return [];

    // Credits already given on earlier invoices of this lease. Credit lines are
    // negative, so flip the sign.
    const applied = await tx.invoiceLine.aggregate({
      where: {
        sourceType: ADVANCE_CREDIT_SOURCE_TYPE,
        sourceId: lease.id,
        invoice: {
          leaseId: lease.id,
          status: { not: 'VOID' },
          periodStart: { lt: period.periodStart },
        },
      },
      _sum: { amount: true },
    });
    const alreadyApplied = money(applied._sum.amount ?? 0).negated();

    const credit = advanceCredit({ rentCharged, advanceTotal, alreadyApplied });
    if (credit.isZero()) return [];

    const left = advanceTotal.minus(alreadyApplied).minus(credit);
    return [
      {
        lineType: InvoiceLineType.CREDIT,
        description: left.greaterThan(0)
          ? `Advance rent applied (${left.toFixed(2)} still to use)`
          : 'Advance rent applied',
        quantity: money(1),
        unitRate: credit.negated(),
        amount: credit.negated(),
        sourceType: ADVANCE_CREDIT_SOURCE_TYPE,
        sourceId: lease.id,
      },
    ];
  }
}
