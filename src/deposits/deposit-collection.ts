import {
  AuditAction,
  DepositEntryType,
  InvoiceLineType,
  InvoiceStatus,
  Prisma,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import {
  add,
  min,
  subtract,
  ZERO,
  type Money,
  type MoneyInput,
} from '../common/money/money.util';

/**
 * How much of an invoice's payments settles its security-deposit lines. The
 * deposit is treated as paid first, so a tenant who pays part of the move-in
 * bill has the deposit covered before the advance rent is.
 */
export function paidTowardDeposit(
  depositLines: MoneyInput,
  amountPaid: MoneyInput,
): Money {
  const covered = min(depositLines, amountPaid);
  return covered.greaterThan(0) ? covered : ZERO;
}

/**
 * What still has to be written so the ledger matches what has been paid. Never
 * negative: the ledger is append-only, so money that later leaves (a refunded
 * or re-allocated payment) is recorded by the landlord as a ledger entry, not
 * guessed here.
 */
export function depositShortfall(
  paidToward: MoneyInput,
  onLedger: MoneyInput,
): Money {
  const gap = subtract(paidToward, onLedger);
  return gap.greaterThan(0) ? gap : ZERO;
}

/**
 * Puts a security deposit on the ledger as soon as the tenant has paid it.
 *
 * Called inside the payment transaction after an invoice's paid amount has been
 * refreshed. It is idempotent: it compares what the lease's invoices say has
 * been paid toward the deposit with what is already collected, and writes only
 * the difference. That also keeps it safe next to a manual "deposit received"
 * entry, which counts as already collected.
 *
 * Collected entries that carry a lease forward (renewals) are not counted;
 * they have their own origin.
 */
export async function recordDepositCollected(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  actorId: string,
): Promise<void> {
  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      leaseId: true,
      propertyGroupId: true,
      invoiceNumber: true,
    },
  });
  if (!invoice) return;

  const withDeposit = await tx.invoice.findMany({
    where: {
      leaseId: invoice.leaseId,
      status: { notIn: [InvoiceStatus.VOID, InvoiceStatus.DRAFT] },
      lines: { some: { lineType: InvoiceLineType.SECURITY_DEPOSIT } },
    },
    select: {
      amountPaid: true,
      lines: {
        where: { lineType: InvoiceLineType.SECURITY_DEPOSIT },
        select: { amount: true },
      },
    },
  });
  if (withDeposit.length === 0) return;

  // One writer per lease at a time, so two payments cannot both see the same
  // shortfall and write it twice.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`deposit:${invoice.leaseId}`}))`;

  const paid = add(
    ...withDeposit.map((row) =>
      paidTowardDeposit(
        add(...row.lines.map((line) => line.amount)),
        row.amountPaid,
      ),
    ),
  );

  const collected = await tx.depositLedger.aggregate({
    where: {
      leaseId: invoice.leaseId,
      entryType: DepositEntryType.COLLECTED,
      relatedLeaseId: null,
    },
    _sum: { amount: true },
  });

  const shortfall = depositShortfall(paid, collected._sum.amount ?? ZERO);
  if (!shortfall.greaterThan(0)) return;

  const created = await tx.depositLedger.create({
    data: {
      leaseId: invoice.leaseId,
      propertyGroupId: invoice.propertyGroupId,
      entryType: DepositEntryType.COLLECTED,
      amount: shortfall,
      reason: `Security deposit received (invoice ${invoice.invoiceNumber ?? invoice.id})`,
      relatedInvoiceId: invoice.id,
      createdBy: actorId,
    } as never,
  });

  await createAuditTrail(tx as never, {
    userId: actorId,
    action: AuditAction.INSERT,
    tableName: 'deposit_ledger',
    recordId: created.id,
    newValues: created as never,
  });
}
