import { Test } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { LeasesService } from '../src/leases/leases.service';
import { InvoicesService } from '../src/billing/invoices.service';
import { PaymentsService } from '../src/payments/payments.service';
import { DepositsService } from '../src/deposits/deposits.service';
import {
  runAsSystem,
  runInOrgScope,
} from '../src/common/scope/org-scope.context';
import {
  createOrgGraph,
  destroyOrgGraph,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

/**
 * The read, list and filter paths on the money-path services.
 *
 * Separated from the lifecycle suite because these assert the *contract* a
 * client depends on — server-side pagination, filters, and totals computed
 * over the whole filtered set rather than the current page. Gate 2 requires
 * "all list endpoints paginate server-side"; v2.1 fetched everything and
 * sliced in memory.
 */
describe('invoicing and payment reads', () => {
  let prisma: PrismaService;
  let leases: LeasesService;
  let invoices: InvoicesService;
  let payments: PaymentsService;
  let deposits: DepositsService;
  let org: OrgGraph;

  const inOrg = <T>(fn: () => Promise<T>) =>
    runInOrgScope(org.propertyGroupId, fn);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    prisma = moduleRef.get(PrismaService, { strict: false });
    leases = moduleRef.get(LeasesService, { strict: false });
    invoices = moduleRef.get(InvoicesService, { strict: false });
    payments = moduleRef.get(PaymentsService, { strict: false });
    deposits = moduleRef.get(DepositsService, { strict: false });

    await prisma.$connect();
    org = await createOrgGraph(prisma, 'reads');
  }, 120_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await prisma.onModuleDestroy();
  }, 60_000);

  describe('invoice list', () => {
    it('paginates server-side and reports the full total', async () => {
      const page = await inOrg(() => invoices.findAll({ page: 1, limit: 1 }));
      expect(page.data).toHaveLength(1);
      // `total` counts the whole filtered set, not the page.
      expect(page.meta.total).toBeGreaterThanOrEqual(1);
      expect(page.meta.page).toBe(1);
      expect(page.meta.limit).toBe(1);
    });

    it('reports billed, paid and outstanding over the whole filtered set', async () => {
      const all = await inOrg(() => invoices.findAll({ page: 1, limit: 100 }));
      const totals = all.meta.totals as {
        billed: number;
        paid: number;
        outstanding: number;
      };
      // The fixture invoice is 12000 billed with 5000 paid.
      expect(totals.billed).toBeGreaterThanOrEqual(12000);
      expect(totals.paid).toBeGreaterThanOrEqual(5000);
      expect(totals.outstanding).toBeGreaterThanOrEqual(7000);
    });

    it('filters by status', async () => {
      const partial = await inOrg(() =>
        invoices.findAll({ status: 'PARTIAL', page: 1, limit: 50 }),
      );
      expect(partial.data.length).toBeGreaterThan(0);
      expect(partial.data.every((i) => i.status === 'PARTIAL')).toBe(true);
    });

    it('filters by lease', async () => {
      const forLease = await inOrg(() =>
        invoices.findAll({ leaseId: org.leaseId, page: 1, limit: 50 }),
      );
      expect(forLease.data.length).toBeGreaterThan(0);
      expect(forLease.data.every((i) => i.leaseId === org.leaseId)).toBe(true);
    });

    it('filters by period window', async () => {
      const inWindow = await inOrg(() =>
        invoices.findAll({
          periodStartFrom: '2026-09-01',
          periodStartTo: '2026-09-30',
          page: 1,
          limit: 50,
        }),
      );
      expect(inWindow.data.length).toBeGreaterThan(0);
      const outOfWindow = await inOrg(() =>
        invoices.findAll({
          periodStartFrom: '2030-01-01',
          periodStartTo: '2030-12-31',
          page: 1,
          limit: 50,
        }),
      );
      expect(outOfWindow.data).toHaveLength(0);
      expect(outOfWindow.meta.total).toBe(0);
    });

    it('filters to overdue only', async () => {
      const overdue = await inOrg(() =>
        invoices.findAll({ overdueOnly: true, page: 1, limit: 50 }),
      );
      expect(overdue.data.every((i) => i.status === 'OVERDUE')).toBe(true);
    });
  });

  describe('invoice detail', () => {
    it('returns lines, allocations and the generated balance', async () => {
      const invoice = await inOrg(() => invoices.findOne(org.invoiceId));
      expect(invoice.lines.length).toBeGreaterThan(0);
      expect(invoice.allocations.length).toBeGreaterThan(0);
      // balance is a generated column, read through the view.
      expect(Number(invoice.balance)).toBe(7000);
      expect(invoice.lease.tenant.id).toBe(org.tenantId);
    });

    it('404s for an invoice that does not exist', async () => {
      await expect(
        inOrg(() => invoices.findOne('no-such-invoice')),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('manual invoice creation and line editing', () => {
    it('opens a draft for a period and accepts manual lines', async () => {
      const created = await inOrg(() =>
        invoices.create(org.propertyGroupId, org.userId, {
          leaseId: org.leaseId,
          periodStart: '2027-03-15',
        }),
      );
      expect(created.status).toBe('DRAFT');
      // No number until it is issued, so an abandoned draft burns none.
      expect(created.invoiceNumber).toBeNull();
      // A manual open runs the same assembly path as the worker, so the rent
      // line is already there — a manual bill and a generated one match.
      const rentLine = created.lines.find((l) => l.lineType === 'RENT');
      expect(rentLine).toBeDefined();
      expect(rentLine?.sourceType).toBe('lease_rent_schedule');
      const rentAmount = Number(rentLine!.amount);

      const withLine = await inOrg(() =>
        invoices.addLine(created.id, org.userId, {
          lineType: 'ADJUSTMENT',
          description: 'Replacement door key',
          quantity: 2,
          unitRate: 125,
        } as never),
      );
      const line = withLine.invoice.lines.find(
        (l) => l.description === 'Replacement door key',
      );
      expect(Number(line?.amount)).toBe(250);
      // A manual line carries no sourceType, so assembly never replaces it.
      expect(line?.sourceType).toBeNull();
      // The header is recomputed from the lines in the same transaction.
      expect(Number(withLine.invoice.total)).toBe(rentAmount + 250);

      const removed = await inOrg(() =>
        invoices.removeLine(created.id, line!.id, org.userId),
      );
      expect(removed.lines.some((l) => l.id === line!.id)).toBe(false);
      expect(Number(removed.total)).toBe(rentAmount);
    });

    it('refuses to issue an invoice with no lines', async () => {
      // A DRAFT lease has no rent schedule, so assembly contributes nothing
      // and the invoice is genuinely empty.
      const tenant = await runAsSystem(
        'test: tenant for an empty invoice',
        () =>
          prisma.tenant.create({
            data: {
              propertyGroupId: org.propertyGroupId,
              firstName: 'Empty',
              lastName: 'Invoice',
              phone: '09199999001',
              email: `empty-${org.slug}@example.test`,
            },
          }),
      );
      const unstarted = await inOrg(() =>
        leases.create(org.propertyGroupId, org.userId, {
          tenantId: tenant.id,
          unitId: org.wholeUnitId,
          leaseType: 'MONTHLY',
          startDate: '2027-05-01',
          rentAmount: 5000,
        } as never),
      );

      const empty = await inOrg(() =>
        invoices.create(org.propertyGroupId, org.userId, {
          leaseId: unstarted.id,
          periodStart: '2027-05-15',
        }),
      );
      expect(empty.lines).toHaveLength(0);
      await expect(
        inOrg(() => invoices.issue(empty.id, org.userId)),
      ).rejects.toThrow(/no lines/);
    });

    it('refuses a second manual invoice for the same period', async () => {
      // UNIQUE(leaseId, periodStart) is what makes a worker retry safe, and it
      // applies to a manual re-open too.
      await inOrg(() =>
        invoices.create(org.propertyGroupId, org.userId, {
          leaseId: org.leaseId,
          periodStart: '2027-07-15',
        }),
      );
      const again = await inOrg(() =>
        invoices.create(org.propertyGroupId, org.userId, {
          leaseId: org.leaseId,
          periodStart: '2027-07-20',
        }),
      );
      // Same July period resolved from the billing day: the existing draft is
      // reused rather than duplicated.
      const drafts = await inOrg(() =>
        prisma.invoice.count({
          where: {
            leaseId: org.leaseId,
            periodStart: new Date('2027-07-01T00:00:00Z'),
          },
        }),
      );
      expect(drafts).toBe(1);
      expect(again.status).toBe('DRAFT');
    });

    it('404s creating an invoice for an unknown lease', async () => {
      await expect(
        inOrg(() =>
          invoices.create(org.propertyGroupId, org.userId, {
            leaseId: 'no-such-lease',
          }),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('voids an unpaid invoice and refuses to void it twice', async () => {
      const draft = await inOrg(() =>
        invoices.create(org.propertyGroupId, org.userId, {
          leaseId: org.leaseId,
          periodStart: '2027-09-15',
        }),
      );
      await inOrg(() =>
        invoices.addLine(draft.id, org.userId, {
          lineType: 'ADJUSTMENT',
          description: 'To be voided',
          unitRate: 10,
        } as never),
      );
      const issued = await inOrg(() => invoices.issue(draft.id, org.userId));
      expect(issued.status).toBe('ISSUED');
      expect(issued.invoiceNumber).toMatch(/^INV-\d{4}-\d{4}$/);

      const voided = await inOrg(() =>
        invoices.void(issued.id, org.userId, { reason: 'Raised in error' }),
      );
      expect(voided.status).toBe('VOID');
      expect(voided.voidReason).toBe('Raised in error');

      await expect(
        inOrg(() => invoices.void(issued.id, org.userId, { reason: 'Again' })),
      ).rejects.toThrow(ConflictException);
    });

    it('refuses to credit a draft, since its lines can just be edited', async () => {
      const draft = await inOrg(() =>
        invoices.create(org.propertyGroupId, org.userId, {
          leaseId: org.leaseId,
          periodStart: '2027-11-15',
        }),
      );
      await expect(
        inOrg(() =>
          invoices.credit(org.propertyGroupId, draft.id, org.userId, {
            amount: 10,
            reason: 'Not applicable to a draft',
          }),
        ),
      ).rejects.toThrow(/still a draft/);
    });
  });

  describe('payment list and detail', () => {
    it('paginates and reports confirmed receipts', async () => {
      const page = await inOrg(() => payments.findAll({ page: 1, limit: 1 }));
      expect(page.data).toHaveLength(1);
      expect(page.meta.total).toBeGreaterThanOrEqual(1);
      const totals = page.meta.totals as { confirmedReceived: number };
      expect(totals.confirmedReceived).toBeGreaterThanOrEqual(5000);
    });

    it('reports allocated and unallocated per payment', async () => {
      const page = await inOrg(() => payments.findAll({ page: 1, limit: 50 }));
      const fixture = page.data.find((p) => p.id === org.paymentId);
      expect(fixture?.allocatedAmount).toBe(5000);
      expect(fixture?.unallocatedAmount).toBe(0);
    });

    it('filters by status, method, lease and date range', async () => {
      const byStatus = await inOrg(() =>
        payments.findAll({ status: 'CONFIRMED', page: 1, limit: 50 }),
      );
      expect(byStatus.data.every((p) => p.status === 'CONFIRMED')).toBe(true);

      const byMethod = await inOrg(() =>
        payments.findAll({ method: 'CASH', page: 1, limit: 50 }),
      );
      expect(byMethod.data.every((p) => p.method === 'CASH')).toBe(true);

      const byLease = await inOrg(() =>
        payments.findAll({ leaseId: org.leaseId, page: 1, limit: 50 }),
      );
      expect(byLease.data.every((p) => p.leaseId === org.leaseId)).toBe(true);

      const outOfRange = await inOrg(() =>
        payments.findAll({
          receivedFrom: '2030-01-01',
          receivedTo: '2030-12-31',
          page: 1,
          limit: 50,
        }),
      );
      expect(outOfRange.data).toHaveLength(0);
    });

    it('returns allocations and gateway transactions on detail', async () => {
      const payment = await inOrg(() => payments.findOne(org.paymentId));
      expect(payment.allocations).toHaveLength(1);
      expect(payment.allocations[0].invoice.id).toBe(org.invoiceId);
      expect(payment.transactions).toHaveLength(1);
      expect(payment.transactions[0].transactionRef).toContain('txn-');
      expect(payment.recordedByUser?.id).toBe(org.userId);
    });

    it('404s for a payment that does not exist', async () => {
      await expect(
        inOrg(() => payments.findOne('no-such-payment')),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('proof review queue', () => {
    const pendingProof = async () =>
      runAsSystem('test: tenant-submitted proof', () =>
        prisma.payment.create({
          data: {
            propertyGroupId: org.propertyGroupId,
            leaseId: org.leaseId,
            amount: 1500,
            method: 'GCASH',
            receivedAt: new Date(),
            status: 'PENDING_REVIEW',
            proofUrl: 's3://renthub-test/proof.jpg',
            // recordedBy null: the tenant initiated it, not staff.
          },
        }),
      );

    it('confirms a proof and allocates it', async () => {
      const proof = await pendingProof();
      const confirmed = await inOrg(() =>
        payments.confirm(org.propertyGroupId, proof.id, org.userId),
      );
      expect(confirmed.status).toBe('CONFIRMED');
      expect(confirmed.confirmedBy).toBe(org.userId);
      expect(confirmed.allocations.length).toBeGreaterThan(0);
    });

    it('rejects a proof with a reason the tenant is told', async () => {
      const proof = await pendingProof();
      const rejected = await inOrg(() =>
        payments.reject(proof.id, org.userId, {
          reason: 'The reference does not match any transfer we received',
        }),
      );
      expect(rejected.status).toBe('REJECTED');
      expect(rejected.rejectionReason).toContain('does not match');
      expect(rejected.allocations).toHaveLength(0);
    });

    it('refuses to confirm a payment that is not awaiting review', async () => {
      await expect(
        inOrg(() =>
          payments.confirm(org.propertyGroupId, org.paymentId, org.userId),
        ),
      ).rejects.toThrow(ConflictException);
      await expect(
        inOrg(() =>
          payments.reject(org.paymentId, org.userId, { reason: 'No' }),
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('refuses to refund a payment that was never confirmed', async () => {
      const proof = await pendingProof();
      await expect(
        inOrg(() => payments.refund(proof.id, org.userId, { reason: 'No' })),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('lease list', () => {
    it('paginates and carries an invoice summary per row', async () => {
      const page = await inOrg(() => leases.findAll({ page: 1, limit: 50 }));
      const row = page.data.find((l) => l.id === org.leaseId);
      expect(row).toBeDefined();
      expect(row?.invoiceSummary.totalBilled).toBeGreaterThanOrEqual(12000);
      expect(row?.availableTransitions).toContain('terminate');

      // Asserted against the view rather than a fixed figure: earlier tests in
      // this suite settle money against the same lease, and the summary has to
      // agree with the ledger whatever the order.
      const live = await inOrg(() =>
        prisma.invoiceBalanceView.aggregate({
          where: {
            leaseId: org.leaseId,
            status: { in: ['ISSUED', 'PARTIAL', 'OVERDUE'] },
          },
          _sum: { balance: true },
        }),
      );
      expect(row?.invoiceSummary.outstanding).toBe(
        Number(live._sum.balance ?? 0),
      );
    });

    it('filters by status, unit, slot and tenant', async () => {
      const active = await inOrg(() =>
        leases.findAll({ status: 'ACTIVE', page: 1, limit: 50 }),
      );
      expect(active.data.every((l) => l.status === 'ACTIVE')).toBe(true);

      const byUnit = await inOrg(() =>
        leases.findAll({ unitId: org.wholeUnitId, page: 1, limit: 50 }),
      );
      expect(byUnit.data.every((l) => l.unitId === org.wholeUnitId)).toBe(true);

      const bySlot = await inOrg(() =>
        leases.findAll({ unitSlotId: org.slotAId, page: 1, limit: 50 }),
      );
      expect(bySlot.data.every((l) => l.unitSlotId === org.slotAId)).toBe(true);

      const byTenant = await inOrg(() =>
        leases.findAll({ tenantId: org.tenantId, page: 1, limit: 50 }),
      );
      expect(byTenant.data.length).toBeGreaterThan(0);
    });

    it('finds leases expiring before a date', async () => {
      const expiring = await inOrg(() =>
        leases.findAll({ expiringBefore: '2028-01-01', page: 1, limit: 50 }),
      );
      expect(expiring.data.length).toBeGreaterThan(0);
      expect(expiring.data.every((l) => l.status === 'ACTIVE')).toBe(true);
    });

    it('404s for a lease that does not exist', async () => {
      await expect(
        inOrg(() => leases.findOne('no-such-lease')),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('deposit ledger reads', () => {
    it('returns entries with a running balance', async () => {
      const ledger = await inOrg(() => deposits.getLedger(org.leaseId));
      // The fixture collected 12000 and nothing has been paid out.
      expect(ledger.balance).toBe(12000);
      expect(ledger.isResolved).toBe(false);
      expect(ledger.entries[0].createdByUser.id).toBe(org.userId);
    });

    it('404s for a lease that does not exist', async () => {
      await expect(
        inOrg(() => deposits.getLedger('no-such-lease')),
      ).rejects.toThrow(NotFoundException);
      await expect(
        inOrg(() =>
          deposits.addEntry('no-such-lease', org.userId, {
            entryType: 'COLLECTED',
            amount: 1,
            reason: 'x',
          } as never),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('refuses a non-positive amount', async () => {
      await expect(
        inOrg(() =>
          deposits.addEntry(org.leaseId, org.userId, {
            entryType: 'COLLECTED',
            amount: 0,
            reason: 'Zero',
          } as never),
        ),
      ).rejects.toThrow(/positive amount/);
    });
  });
});
