import { InvoiceLineType, Prisma } from '../generated/prisma/client';
import type { BillingPeriod } from '../common/billing/billing-period.util';

/**
 * The extension point that stops Phase 1 depending on Phase 2.
 *
 * v4 §Build Order: v2.1 specified lease activation and the billing cron — both
 * Phase 1 — as required to "Generate FLAT_FEE LeaseAddonBill rows", while
 * add-ons were Phase 2. The build order at the bottom of that section also
 * disagreed with the phase tags above it.
 *
 * v4 resolves it here. Phase 1 invoice assembly emits RENT and PRORATED_RENT
 * only, through this interface. Phase 2 registers the add-on and utility
 * contributors against the same interface — with no Phase 1 code changes.
 */

/** A line a contributor wants on the invoice. Amounts are already rounded. */
export type InvoiceLineDraft = {
  lineType: InvoiceLineType;
  /** Tenant-facing text, e.g. "Electricity 142 kWh @ ₱11.50". */
  description: string;
  quantity: Prisma.Decimal;
  unitRate: Prisma.Decimal;
  amount: Prisma.Decimal;
  /**
   * Provenance: `lease_rent_schedule`, `unit_addon`, `utility_reading`.
   * Every generated line is traceable to why it exists, and assembly uses it
   * to replace its own lines on a re-run without touching manual ones.
   */
  sourceType: string;
  sourceId?: string | null;
  /** Set when the line's window differs from the invoice's, as proration does. */
  periodStart?: Date | null;
  periodEnd?: Date | null;
};

/** The lease fields a contributor may rely on. */
export type ContributableLease = {
  id: string;
  propertyGroupId: string;
  unitId: string;
  unitSlotId: string | null;
  startDate: Date;
  endDate: Date | null;
  moveInDate: Date;
  moveOutDate: Date | null;
  billingDay: number;
  prorationMethod: 'DAILY' | 'NONE';
  rentAmount: Prisma.Decimal;
  terminatedAt: Date | null;
};

export type ContributionContext = {
  lease: ContributableLease;
  period: BillingPeriod;
  /**
   * The transaction the invoice is being assembled in. A contributor must use
   * this rather than the injected client, or its reads will not see the
   * invoice being built and its writes will not roll back with it.
   */
  tx: Prisma.TransactionClient;
  /** Snapshotted from the organization at issue. */
  currencyCode: string;
  /**
   * Lines the contributors before this one have produced for this invoice.
   * A contributor that adjusts what others charged, such as the advance rent
   * credit, reads them; most ignore it.
   */
  drafts?: readonly InvoiceLineDraft[];
};

/**
 * Contributes lines to a DRAFT invoice.
 *
 * A contributor must be idempotent: assembly may run repeatedly for the same
 * lease and period — a worker retry, a manual re-run, a reading arriving after
 * the first pass — and must not produce duplicate lines. Assembly guarantees
 * this by deleting the contributor's previous lines (matched on `sourceType`)
 * before inserting the new ones, so a contributor only has to return the
 * correct current set.
 */
export interface InvoiceLineContributor {
  /** Stable identifier, used in logs and to report which contributors ran. */
  readonly name: string;

  /**
   * The sourceType values this contributor owns. Assembly replaces only lines
   * carrying these, which is what keeps manually added lines intact.
   */
  readonly sourceTypes: string[];

  contribute(context: ContributionContext): Promise<InvoiceLineDraft[]>;
}

/**
 * Injection token for the contributor list. Phase 2 adds its providers to this
 * multi-provider array; nothing in Phase 1 changes.
 */
export const INVOICE_LINE_CONTRIBUTORS = Symbol('INVOICE_LINE_CONTRIBUTORS');
