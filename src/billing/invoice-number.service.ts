import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

/**
 * Allocates the next invoice number for an organization.
 *
 * Numbers are assigned at issue, not at creation — a draft has no number, so
 * an abandoned draft does not burn one and leave a gap an auditor will ask
 * about.
 *
 * Serialized by a per-organization transaction-scoped advisory lock. Two staff
 * issuing invoices in the same second would otherwise both read the same max
 * and one would lose to uq_invoice_number_org. The lock is held only for the
 * rest of the transaction and is keyed on the org, so it never blocks a
 * different landlord.
 */
@Injectable()
export class InvoiceNumberService {
  /** Namespace for the advisory lock, so it cannot collide with another feature. */
  private static readonly LOCK_NAMESPACE = 'renthub:invoice_number';

  async allocate(
    tx: Prisma.TransactionClient,
    propertyGroupId: string,
    issuedAt: Date,
  ): Promise<string> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        hashtext(${InvoiceNumberService.LOCK_NAMESPACE}),
        hashtext(${propertyGroupId})
      )
    `;

    const year = issuedAt.getUTCFullYear();
    const prefix = `INV-${year}-`;

    // The highest number issued this year for this org. Ordering the text
    // descending works because the sequence is zero-padded to a fixed width.
    const [latest] = await tx.invoice.findMany({
      where: {
        propertyGroupId,
        invoiceNumber: { startsWith: prefix },
      },
      orderBy: { invoiceNumber: 'desc' },
      take: 1,
      select: { invoiceNumber: true },
    });

    const lastSequence = latest?.invoiceNumber
      ? Number.parseInt(latest.invoiceNumber.slice(prefix.length), 10)
      : 0;

    const next = Number.isFinite(lastSequence) ? lastSequence + 1 : 1;
    return `${prefix}${String(next).padStart(4, '0')}`;
  }

  /**
   * Human lease reference, unique per organization. Same reasoning as invoice
   * numbers, and the same lock namespace keyed on a different discriminator.
   */
  async allocateLeaseNumber(
    tx: Prisma.TransactionClient,
    propertyGroupId: string,
    createdAt: Date,
  ): Promise<string> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(
        hashtext('renthub:lease_number'),
        hashtext(${propertyGroupId})
      )
    `;

    const prefix = `LSE-${createdAt.getUTCFullYear()}-`;

    const [latest] = await tx.lease.findMany({
      where: { propertyGroupId, leaseNumber: { startsWith: prefix } },
      orderBy: { leaseNumber: 'desc' },
      take: 1,
      select: { leaseNumber: true },
    });

    const lastSequence = latest?.leaseNumber
      ? Number.parseInt(latest.leaseNumber.slice(prefix.length), 10)
      : 0;

    const next = Number.isFinite(lastSequence) ? lastSequence + 1 : 1;
    return `${prefix}${String(next).padStart(4, '0')}`;
  }
}
