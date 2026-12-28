import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { CapacityDb } from './space-usage.helper';

/**
 * Property-scoped staff access.
 *
 * `null` means "every property" — owners, admins and any staff member whose
 * `hasAllProperties` is true. An array means the member may work only in those
 * properties; an empty array means none. `OrgScopeGuard` resolves it once per
 * request and attaches it to the request, so a route never looks it up again.
 *
 * A property the member cannot reach is reported as not found, not forbidden:
 * the frontend redirects every 403 to /forbidden (D-03), and whether a
 * property exists is not something a restricted member should be able to probe.
 */
export type AllowedProperties = string[] | null;

export async function resolveAllowedPropertyIds(
  db: CapacityDb,
  member: {
    id: string;
    hasAllProperties: boolean;
    role?: { code?: string | null } | null;
  },
): Promise<AllowedProperties> {
  if (member.role?.code !== 'STAFF' || member.hasAllProperties) return null;
  const rows = await db.propertyMemberAccess.findMany({
    where: { memberId: member.id },
    select: { propertyId: true },
  });
  return rows.map((row) => row.propertyId);
}

export function canAccessProperty(
  allowed: AllowedProperties,
  propertyId: string,
): boolean {
  return allowed === null || allowed.includes(propertyId);
}

export function assertPropertyAllowed(
  allowed: AllowedProperties,
  propertyId: string,
  what = 'Property',
): void {
  if (!canAccessProperty(allowed, propertyId)) {
    throw new NotFoundException(`${what} not found`);
  }
}

/** `{}` for unrestricted members, so it can always be spread into a where. */
export function propertyIdFilter(
  allowed: AllowedProperties,
): Prisma.StringFilter | undefined {
  return allowed === null ? undefined : { in: allowed };
}

/** Where fragments per model, so every route narrows the same way. */
export const propertyWhere = {
  property: (allowed: AllowedProperties): Prisma.PropertyWhereInput =>
    allowed === null ? {} : { id: { in: allowed } },
  unit: (allowed: AllowedProperties): Prisma.UnitWhereInput =>
    allowed === null ? {} : { propertyId: { in: allowed } },
  lease: (allowed: AllowedProperties): Prisma.LeaseWhereInput =>
    allowed === null ? {} : { unit: { propertyId: { in: allowed } } },
  invoice: (allowed: AllowedProperties): Prisma.InvoiceWhereInput =>
    allowed === null
      ? {}
      : { lease: { unit: { propertyId: { in: allowed } } } },
  payment: (allowed: AllowedProperties): Prisma.PaymentWhereInput =>
    allowed === null
      ? {}
      : { lease: { unit: { propertyId: { in: allowed } } } },
  meter: (allowed: AllowedProperties): Prisma.MeterWhereInput =>
    allowed === null ? {} : { propertyId: { in: allowed } },
  /**
   * Tenants belong to the organization, not a property, so a restricted member
   * sees a tenant who has a lease on an allowed property, plus a tenant with
   * no lease yet (otherwise nobody restricted could onboard one).
   */
  tenant: (allowed: AllowedProperties): Prisma.TenantWhereInput =>
    allowed === null
      ? {}
      : {
          OR: [
            { leases: { none: {} } },
            { leases: { some: { unit: { propertyId: { in: allowed } } } } },
          ],
        },
};

/**
 * Single-record checks. Each resolves the record's property and treats an
 * inaccessible record exactly like a missing one. Unrestricted members return
 * before any query runs, so owners and admins pay nothing for this.
 */
async function assertViaProperty(
  allowed: AllowedProperties,
  what: string,
  load: () => Promise<string | null | undefined>,
): Promise<void> {
  if (allowed === null) return;
  const propertyId = await load();
  if (!propertyId || !allowed.includes(propertyId)) {
    throw new NotFoundException(`${what} not found`);
  }
}

export const assertAllowed = {
  lease: (db: CapacityDb, allowed: AllowedProperties, leaseId: string) =>
    assertViaProperty(allowed, 'Lease', async () => {
      const row = await db.lease.findUnique({
        where: { id: leaseId },
        select: { unit: { select: { propertyId: true } } },
      });
      return row?.unit?.propertyId;
    }),
  unit: (db: CapacityDb, allowed: AllowedProperties, unitId: string) =>
    assertViaProperty(allowed, 'Unit', async () => {
      const row = await db.unit.findUnique({
        where: { id: unitId },
        select: { propertyId: true },
      });
      return row?.propertyId;
    }),
  invoice: (db: CapacityDb, allowed: AllowedProperties, invoiceId: string) =>
    assertViaProperty(allowed, 'Invoice', async () => {
      const row = await db.invoice.findUnique({
        where: { id: invoiceId },
        select: {
          lease: { select: { unit: { select: { propertyId: true } } } },
        },
      });
      return row?.lease?.unit?.propertyId;
    }),
  payment: (db: CapacityDb, allowed: AllowedProperties, paymentId: string) =>
    assertViaProperty(allowed, 'Payment', async () => {
      const row = await db.payment.findUnique({
        where: { id: paymentId },
        select: {
          lease: { select: { unit: { select: { propertyId: true } } } },
        },
      });
      return row?.lease?.unit?.propertyId;
    }),
  meter: (db: CapacityDb, allowed: AllowedProperties, meterId: string) =>
    assertViaProperty(allowed, 'Meter', async () => {
      const row = await db.meter.findUnique({
        where: { id: meterId },
        select: { propertyId: true },
      });
      return row?.propertyId;
    }),
  utilityAccount: (
    db: CapacityDb,
    allowed: AllowedProperties,
    accountId: string,
  ) =>
    assertViaProperty(allowed, 'Utility account', async () => {
      const row = await db.utilityAccount.findUnique({
        where: { id: accountId },
        select: { propertyId: true },
      });
      return row?.propertyId;
    }),
  allocationRun: (db: CapacityDb, allowed: AllowedProperties, runId: string) =>
    assertViaProperty(allowed, 'Allocation run', async () => {
      const row = await db.allocationRun.findUnique({
        where: { id: runId },
        select: { account: { select: { propertyId: true } } },
      });
      return row?.account?.propertyId;
    }),
};

/**
 * A `leaseId` filter that confines a query to the member's properties.
 *
 * Expressed as lease ids rather than a nested relation filter because some
 * readers (the invoice balance view) have a leaseId column but no relation to
 * filter through. `requested` is a leaseId the caller already asked for; if it
 * is outside the member's properties the result is simply empty.
 */
export async function leaseIdFilter(
  db: CapacityDb,
  allowed: AllowedProperties,
  requested?: string,
): Promise<string | { in: string[] } | undefined> {
  if (allowed === null) return requested;
  const leases = await db.lease.findMany({
    where: propertyWhere.lease(allowed),
    select: { id: true },
  });
  const ids = leases.map((lease) => lease.id);
  if (requested === undefined) return { in: ids };
  return ids.includes(requested) ? requested : { in: [] };
}

export interface InviteAccessInput {
  hasAllProperties?: boolean;
  propertyIds?: string[];
}

/**
 * What property access a new member gets. Only STAFF can be narrowed, and a
 * staff invitation has to say which: all properties, or a specific list. There
 * is no silent default, so an owner never grants more access than they meant.
 */
export function planInviteAccess(
  roleCode: string,
  input: InviteAccessInput,
): { hasAllProperties: boolean; propertyIds: string[] } {
  const ids = [...new Set(input.propertyIds ?? [])];

  if (roleCode !== 'STAFF') {
    if (input.hasAllProperties === false || ids.length > 0) {
      throw new BadRequestException(
        'Property access can only be limited for STAFF members. Owners and ' +
          'administrators always see every property.',
      );
    }
    return { hasAllProperties: true, propertyIds: [] };
  }

  if (input.hasAllProperties === true) {
    if (ids.length > 0) {
      throw new BadRequestException(
        'Give either hasAllProperties or a list of propertyIds, not both.',
      );
    }
    return { hasAllProperties: true, propertyIds: [] };
  }

  if (ids.length === 0) {
    throw new BadRequestException(
      'Choose which properties this staff member can work in, or set ' +
        'hasAllProperties to true.',
    );
  }
  return { hasAllProperties: false, propertyIds: ids };
}
