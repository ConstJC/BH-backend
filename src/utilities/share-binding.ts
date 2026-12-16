import { InvoiceStatus, Prisma } from '../generated/prisma/client';
import { recomputeTotals } from '../billing/invoice-assembly.service';

export const SHARE_SOURCE_TYPE = 'allocation_share';

/**
 * Ties shares to the lines that billed them, in the same transaction that
 * issues the invoice. Draft lines are rebuilt on every assembly, so the link
 * can only be made once they are frozen.
 */
export async function bindShares(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<void> {
  const lines = await tx.invoiceLine.findMany({
    where: { invoiceId, sourceType: SHARE_SOURCE_TYPE },
    select: { id: true, sourceId: true },
  });
  for (const line of lines) {
    await tx.allocationShare.updateMany({
      where: { id: line.sourceId ?? '', invoiceLineId: null },
      data: { invoiceLineId: line.id },
    });
  }
}

/** A voided invoice gives its shares back, to be billed on the next one. */
export async function unbindShares(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<void> {
  await tx.allocationShare.updateMany({
    where: { invoiceLine: { invoiceId } },
    data: { invoiceLineId: null },
  });
}

/** Removes a voided run's lines from invoices that have not been issued. */
export async function removeDraftShareLines(
  tx: Prisma.TransactionClient,
  runId: string,
): Promise<void> {
  const shares = await tx.allocationShare.findMany({
    where: { runId },
    select: { id: true },
  });
  const where = {
    sourceType: SHARE_SOURCE_TYPE,
    sourceId: { in: shares.map((share) => share.id) },
    invoice: { status: InvoiceStatus.DRAFT },
  };
  const lines = await tx.invoiceLine.findMany({
    where,
    select: { id: true, invoiceId: true },
  });
  if (lines.length === 0) return;
  await tx.invoiceLine.updateMany({
    where: { id: { in: lines.map((line) => line.id) } },
    data: { deletedAt: new Date() },
  });
  for (const invoiceId of new Set(lines.map((line) => line.invoiceId))) {
    await recomputeTotals(tx, invoiceId);
  }
}
