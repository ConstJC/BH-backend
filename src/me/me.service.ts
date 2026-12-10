import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { InvoiceStatus, LeaseStatus } from '../generated/prisma/client';
import { add } from '../common/money/money.util';
import { runAsSystem, runInOrgScope } from '../common/scope/org-scope.context';

/**
 * The tenant's own view of their tenancy.
 *
 * v4 reverses v2.1's "tenant is mobile-only" decision, which left tenants with
 * no access at all — v2.1's login pointed them at a route that was never built.
 * This is the Phase 1 slice: enough for /portal to be a real destination.
 * Itemized invoice detail, e-payment, proof upload and receipts are Phase 3.
 *
 * Every response is built from an explicit allow-list rather than by stripping
 * a full entity, so a column added later is invisible here until someone
 * chooses to expose it. internalNotes in particular must never appear.
 */
@Injectable()
export class MeService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolves the tenant record for a portal user.
   *
   * Runs unscoped on purpose: a tenant has no :pgId in their path, and their
   * organization is derived from their own tenant row — never from a parameter
   * they could supply.
   */
  private async resolveTenant(userId: string) {
    const tenant = await runAsSystem(
      'resolving a portal user’s own tenant record and organization',
      () =>
        this.prisma.tenant.findFirst({
          where: { userId },
          select: { id: true, propertyGroupId: true },
        }),
    );

    if (!tenant) {
      throw new NotFoundException(
        'No tenant record is linked to this account yet. Ask your landlord to ' +
          'send a portal invitation.',
      );
    }

    return tenant;
  }

  async getProfile(userId: string) {
    const { id: tenantId, propertyGroupId } = await this.resolveTenant(userId);

    return runInOrgScope(propertyGroupId, async () => {
      const tenant = await this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          status: true,
          emergencyContact: true,
          // internalNotes is deliberately absent.
          user: {
            select: { id: true, email: true, isEmailVerified: true },
          },
          propertyGroup: {
            select: {
              id: true,
              groupName: true,
              currencyCode: true,
              timezone: true,
            },
          },
        },
      });

      const leases = await this.prisma.lease.findMany({
        where: {
          tenantId,
          status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
        },
        orderBy: { startDate: 'desc' },
        select: {
          id: true,
          leaseNumber: true,
          status: true,
          startDate: true,
          endDate: true,
          moveInDate: true,
          billingDay: true,
          gracePeriodDays: true,
          unit: {
            select: {
              id: true,
              unitName: true,
              occupancyMode: true,
              property: {
                select: {
                  id: true,
                  propertyName: true,
                  addressLine: true,
                  city: true,
                },
              },
            },
          },
          unitSlot: { select: { id: true, slotLabel: true } },
          rentSchedule: {
            where: { effectiveUntil: null },
            orderBy: { effectiveFrom: 'desc' },
            take: 1,
            select: { rentAmount: true, effectiveFrom: true },
          },
        },
      });

      const leaseIds = leases.map((lease) => lease.id);

      // Only ISSUED and later: a draft invoice is still being assembled and is
      // never shown to the tenant.
      const [outstanding, nextDue, deposit] = await Promise.all([
        this.prisma.invoiceBalanceView.aggregate({
          where: {
            leaseId: { in: leaseIds },
            status: {
              in: [
                InvoiceStatus.ISSUED,
                InvoiceStatus.PARTIAL,
                InvoiceStatus.OVERDUE,
              ],
            },
          },
          _sum: { balance: true },
        }),
        this.prisma.invoiceBalanceView.findFirst({
          where: {
            leaseId: { in: leaseIds },
            status: {
              in: [
                InvoiceStatus.ISSUED,
                InvoiceStatus.PARTIAL,
                InvoiceStatus.OVERDUE,
              ],
            },
          },
          orderBy: [{ dueDate: 'asc' }],
          select: {
            id: true,
            invoiceNumber: true,
            dueDate: true,
            total: true,
            amountPaid: true,
            balance: true,
            status: true,
            periodStart: true,
            periodEnd: true,
          },
        }),
        this.prisma.depositLedger.aggregate({
          where: { leaseId: { in: leaseIds } },
          _sum: { amount: true },
        }),
      ]);

      const overdueCount = await this.prisma.invoice.count({
        where: { leaseId: { in: leaseIds }, status: InvoiceStatus.OVERDUE },
      });

      return {
        tenant: {
          id: tenant.id,
          firstName: tenant.firstName,
          lastName: tenant.lastName,
          email: tenant.email,
          phone: tenant.phone,
          status: tenant.status,
          emergencyContact: tenant.emergencyContact,
        },
        account: tenant.user,
        organization: tenant.propertyGroup,
        leases: leases.map(({ rentSchedule, ...lease }) => ({
          ...lease,
          currentRent: rentSchedule[0]?.rentAmount ?? null,
        })),
        balance: {
          outstanding: Number(outstanding._sum.balance ?? 0),
          overdueInvoices: overdueCount,
          nextDue,
          depositBalance: Number(deposit._sum.amount ?? 0),
        },
      };
    });
  }

  /** Issued invoices only — drafts are never exposed to the tenant. */
  async getInvoices(userId: string) {
    const { id: tenantId, propertyGroupId } = await this.resolveTenant(userId);

    return runInOrgScope(propertyGroupId, async () => {
      const invoices = await this.prisma.invoice.findMany({
        where: {
          lease: { tenantId },
          status: { not: InvoiceStatus.DRAFT },
        },
        orderBy: [{ periodStart: 'desc' }],
        select: {
          id: true,
          invoiceNumber: true,
          status: true,
          currencyCode: true,
          periodStart: true,
          periodEnd: true,
          issuedAt: true,
          dueDate: true,
          subtotal: true,
          total: true,
          amountPaid: true,
          lines: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              lineType: true,
              description: true,
              quantity: true,
              unitRate: true,
              amount: true,
              periodStart: true,
              periodEnd: true,
              // sourceType/sourceId are org-internal provenance, not tenant-facing.
            },
          },
          lease: {
            select: {
              id: true,
              leaseNumber: true,
              unit: { select: { unitName: true } },
              unitSlot: { select: { slotLabel: true } },
            },
          },
        },
      });

      const balances = await this.prisma.invoiceBalanceView.findMany({
        where: { id: { in: invoices.map((i) => i.id) } },
        select: { id: true, balance: true },
      });
      const balanceById = new Map(balances.map((b) => [b.id, b.balance]));

      return {
        data: invoices.map((invoice) => ({
          ...invoice,
          balance: balanceById.get(invoice.id) ?? null,
        })),
        meta: {
          outstanding: Number(
            add(
              ...invoices
                .filter((i) =>
                  ['ISSUED', 'PARTIAL', 'OVERDUE'].includes(i.status),
                )
                .map((i) => balanceById.get(i.id) ?? 0),
            ),
          ),
        },
      };
    });
  }

  /** Confirmed receipts, so the tenant can see what has been credited. */
  async getPayments(userId: string) {
    const { id: tenantId, propertyGroupId } = await this.resolveTenant(userId);

    return runInOrgScope(propertyGroupId, () =>
      this.prisma.payment.findMany({
        where: { lease: { tenantId } },
        orderBy: { receivedAt: 'desc' },
        select: {
          id: true,
          amount: true,
          currencyCode: true,
          method: true,
          receivedAt: true,
          reference: true,
          status: true,
          proofUrl: true,
          rejectionReason: true,
          allocations: {
            select: {
              amount: true,
              invoice: { select: { id: true, invoiceNumber: true } },
            },
          },
          // recordedBy / confirmedBy identify staff and stay internal.
        },
      }),
    );
  }
}
