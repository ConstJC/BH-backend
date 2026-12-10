import { InvoiceStatus, Prisma } from '../generated/prisma/client';
import {
  add,
  min,
  type Money,
  money,
  subtract,
} from '../common/money/money.util';

/**
 * Allocating a payment across invoices.
 *
 * v2.1 could not express this at all: a PAYMENTS row was simultaneously the
 * bill, the amount due, the amount paid and the status, while add-on charges
 * lived in a separate table with their own statuses. Three things followed —
 * a tenant's total for a period had no single number, there was no rule for
 * spreading a partial payment across rent and add-ons, and money could only
 * ever flow one way.
 *
 * The default rule is oldest issued invoice first. Staff may override it by
 * supplying explicit allocations.
 */

export type AllocationPlan = {
  invoiceId: string;
  amount: Money;
};

/** What is left of a payment after its existing allocations. */
export async function unallocatedAmount(
  tx: Prisma.TransactionClient,
  paymentId: string,
): Promise<Money> {
  const payment = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: { amount: true, allocations: { select: { amount: true } } },
  });
  return subtract(
    payment.amount,
    add(...payment.allocations.map((a) => a.amount)),
  );
}

/**
 * Plans how to spread `amount` across a lease's outstanding invoices,
 * oldest-first.
 *
 * Overpayment is deliberately left unallocated rather than forced onto an
 * invoice: it stays on the payment as a credit the landlord can allocate to a
 * future invoice, which is what makes an overpayment recoverable instead of
 * silently absorbed.
 */
export async function planOldestFirst(
  tx: Prisma.TransactionClient,
  leaseId: string,
  amount: Money,
): Promise<AllocationPlan[]> {
  const outstanding = await tx.invoiceBalanceView.findMany({
    where: {
      leaseId,
      status: {
        in: [
          InvoiceStatus.ISSUED,
          InvoiceStatus.PARTIAL,
          InvoiceStatus.OVERDUE,
        ],
      },
    },
    orderBy: [{ periodStart: 'asc' }, { id: 'asc' }],
    select: { id: true, balance: true },
  });

  const plan: AllocationPlan[] = [];
  let remaining = amount;

  for (const invoice of outstanding) {
    if (remaining.lessThanOrEqualTo(0)) break;
    const balance = money(invoice.balance);
    if (balance.lessThanOrEqualTo(0)) continue;

    const share = min(remaining, balance);
    plan.push({ invoiceId: invoice.id, amount: share });
    remaining = subtract(remaining, share);
  }

  return plan;
}

/**
 * Validates an explicit allocation plan against the payment and the invoices.
 *
 * The database trigger assert_allocation_within_payment is the real guarantee
 * against over-allocation; this produces a readable 422 first.
 */
export async function validatePlan(
  tx: Prisma.TransactionClient,
  params: {
    leaseId: string;
    available: Money;
    plan: AllocationPlan[];
  },
): Promise<string | null> {
  const { leaseId, available, plan } = params;

  if (plan.length === 0) {
    return 'Provide at least one allocation.';
  }

  const total = add(...plan.map((entry) => entry.amount));
  if (total.greaterThan(available)) {
    return (
      `Allocations total ${total.toFixed(2)} but only ${available.toFixed(2)} ` +
      'of this payment is unallocated.'
    );
  }

  const invoiceIds = plan.map((entry) => entry.invoiceId);
  if (new Set(invoiceIds).size !== invoiceIds.length) {
    return 'Each invoice may appear only once in an allocation plan.';
  }

  const invoices = await tx.invoiceBalanceView.findMany({
    where: { id: { in: invoiceIds } },
    select: { id: true, leaseId: true, balance: true, status: true },
  });

  for (const entry of plan) {
    const invoice = invoices.find((row) => row.id === entry.invoiceId);
    if (!invoice) {
      return `Invoice ${entry.invoiceId} does not exist in this organization.`;
    }
    if (invoice.leaseId !== leaseId) {
      return `Invoice ${entry.invoiceId} belongs to a different lease.`;
    }
    if (invoice.status === InvoiceStatus.DRAFT) {
      return `Invoice ${entry.invoiceId} has not been issued yet.`;
    }
    if (invoice.status === InvoiceStatus.VOID) {
      return `Invoice ${entry.invoiceId} is void.`;
    }
    if (entry.amount.lessThanOrEqualTo(0)) {
      return `Allocation for invoice ${entry.invoiceId} must be positive.`;
    }
    if (entry.amount.greaterThan(money(invoice.balance))) {
      return (
        `Allocation of ${entry.amount.toFixed(2)} exceeds the ` +
        `${money(invoice.balance).toFixed(2)} still owed on invoice ${entry.invoiceId}.`
      );
    }
  }

  return null;
}
