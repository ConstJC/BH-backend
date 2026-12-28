import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  InvoiceStatus,
  Prisma,
  type Invoice,
} from '../generated/prisma/client';
import { add, ZERO } from '../common/money/money.util';
import type { BillingPeriod } from '../common/billing/billing-period.util';
import {
  ContributableLease,
  INVOICE_LINE_CONTRIBUTORS,
  type InvoiceLineContributor,
  type InvoiceLineDraft,
} from './invoice-line-contributor';

/**
 * Assembles a DRAFT invoice for one lease and one billing period.
 *
 * Idempotent by construction, which is what makes a worker retry safe:
 *
 * - the invoice itself is guarded by UNIQUE(leaseId, periodStart), so a second
 *   run finds the existing row instead of creating a duplicate;
 * - each contributor's previous lines are deleted before its new ones are
 *   inserted, matched on the sourceType values it declares — so a reading that
 *   arrives after the first pass updates its line rather than adding a second;
 * - manually added lines (sourceType null) are never touched, because no
 *   contributor claims them.
 *
 * An ISSUED invoice is immutable. Assembly refuses to touch one — a later
 * correction becomes a credit or adjustment line on the next invoice.
 */
@Injectable()
export class InvoiceAssemblyService {
  private readonly logger = new Logger(InvoiceAssemblyService.name);

  constructor(
    @Inject(INVOICE_LINE_CONTRIBUTORS)
    private readonly contributors: InvoiceLineContributor[],
  ) {}

  /** Which contributors are registered, for the module-boundary test. */
  get registeredContributors(): string[] {
    return this.contributors.map((contributor) => contributor.name);
  }

  /**
   * Opens (or reuses) the DRAFT invoice for this period and refreshes its
   * generated lines. Returns the invoice with its lines and a note of whether
   * it was created or reused.
   */
  async assemble(params: {
    tx: Prisma.TransactionClient;
    lease: ContributableLease;
    period: BillingPeriod;
    currencyCode: string;
  }): Promise<{ invoice: Invoice; created: boolean; skipped?: string }> {
    const { tx, lease, period, currencyCode } = params;

    const existing = await tx.invoice.findFirst({
      where: { leaseId: lease.id, periodStart: period.periodStart },
    });

    if (existing && existing.status !== InvoiceStatus.DRAFT) {
      // Already frozen. Re-running the cycle must not rewrite it.
      return {
        invoice: existing,
        created: false,
        skipped: `invoice ${existing.invoiceNumber ?? existing.id} is ${existing.status}`,
      };
    }

    const invoice =
      existing ??
      (await tx.invoice.create({
        data: {
          leaseId: lease.id,
          propertyGroupId: lease.propertyGroupId,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          status: InvoiceStatus.DRAFT,
          currencyCode,
          subtotal: ZERO,
          total: ZERO,
        },
      }));

    const drafts: InvoiceLineDraft[] = [];
    const ownedSourceTypes = new Set<string>();

    for (const contributor of this.contributors) {
      contributor.sourceTypes.forEach((sourceType) =>
        ownedSourceTypes.add(sourceType),
      );
      const contributed = await contributor.contribute({
        lease,
        period,
        tx,
        currencyCode,
        drafts,
      });
      drafts.push(...contributed);
    }

    // Replace only the generated lines. A hard delete is correct here: these
    // rows are derived, and keeping soft-deleted copies of every re-run would
    // make the invoice's own line history unreadable.
    if (ownedSourceTypes.size > 0) {
      await tx.$executeRaw`
        DELETE FROM invoice_lines
        WHERE "invoiceId" = ${invoice.id}
          AND "sourceType" = ANY(${Array.from(ownedSourceTypes)}::text[])
      `;
    }

    if (drafts.length > 0) {
      await tx.invoiceLine.createMany({
        data: drafts.map((draft) => ({
          invoiceId: invoice.id,
          propertyGroupId: lease.propertyGroupId,
          lineType: draft.lineType,
          description: draft.description,
          quantity: draft.quantity,
          unitRate: draft.unitRate,
          amount: draft.amount,
          sourceType: draft.sourceType,
          sourceId: draft.sourceId ?? null,
          periodStart: draft.periodStart ?? null,
          periodEnd: draft.periodEnd ?? null,
        })),
      });
    }

    const updated = await recomputeTotals(tx, invoice.id);

    this.logger.debug(
      `Assembled invoice ${invoice.id} for lease ${lease.id} ` +
        `(${period.periodStart.toISOString().slice(0, 10)}): ` +
        `${drafts.length} generated lines from [${this.registeredContributors.join(', ')}]`,
    );

    return { invoice: updated, created: !existing };
  }
}

/**
 * Recomputes subtotal and total from the lines, in the same transaction as any
 * line write — so the invoice header can never disagree with its own lines,
 * and the generated `balance` column stays meaningful.
 */
export async function recomputeTotals(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<Invoice> {
  const lines = await tx.invoiceLine.findMany({
    where: { invoiceId },
    select: { amount: true },
  });

  const subtotal = add(...lines.map((line) => line.amount));

  return tx.invoice.update({
    where: { id: invoiceId },
    // subtotal and total diverge only once discounts exist, which is Phase 4.
    data: { subtotal, total: subtotal },
  });
}
