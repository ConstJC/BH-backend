import { Test } from '@nestjs/testing';
import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { LeasesService } from '../src/leases/leases.service';
import { InvoicesService } from '../src/billing/invoices.service';
import { BillingRunService } from '../src/billing/billing-run.service';
import { PaymentsService } from '../src/payments/payments.service';
import { DepositsService } from '../src/deposits/deposits.service';
import { InvoiceAssemblyService } from '../src/billing/invoice-assembly.service';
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
 * Gate 1: "Every lease state reachable; every transition tested" and "70%+
 * coverage on lease, invoice, payment and deposit services".
 *
 * Runs the real services through the real DI container against a real
 * PostgreSQL, because the guarantees under test — the partial unique indexes,
 * the slot trigger, the over-allocation trigger, the generated balance column —
 * only exist in the database. A mocked Prisma would assert nothing.
 */
describe('lease lifecycle (services + database)', () => {
  let prisma: PrismaService;
  let leases: LeasesService;
  let invoices: InvoicesService;
  let billingRun: BillingRunService;
  let payments: PaymentsService;
  let deposits: DepositsService;
  let assembly: InvoiceAssemblyService;
  let org: OrgGraph;

  const inOrg = <T>(fn: () => Promise<T>) =>
    runInOrgScope(org.propertyGroupId, fn);
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    prisma = moduleRef.get(PrismaService, { strict: false });
    leases = moduleRef.get(LeasesService, { strict: false });
    invoices = moduleRef.get(InvoicesService, { strict: false });
    billingRun = moduleRef.get(BillingRunService, { strict: false });
    payments = moduleRef.get(PaymentsService, { strict: false });
    deposits = moduleRef.get(DepositsService, { strict: false });
    assembly = moduleRef.get(InvoiceAssemblyService, { strict: false });

    await prisma.$connect();
    org = await createOrgGraph(prisma, 'lifecycle');
  }, 120_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await prisma.onModuleDestroy();
  }, 60_000);

  /** A fresh tenant per test, so uniqueness and slot holds never collide. */
  let seq = 0;
  const newTenant = async () => {
    seq += 1;
    return runAsSystem('test: tenant fixture', () =>
      prisma.tenant.create({
        data: {
          propertyGroupId: org.propertyGroupId,
          firstName: 'Case',
          lastName: `Tenant${seq}`,
          phone: `0918${String(seq).padStart(7, '0')}`,
          email: `case-${seq}-${org.slug}@example.test`,
        },
      }),
    );
  };

  const draftOnFreeSlot = async (overrides: Record<string, unknown> = {}) => {
    const tenant = await newTenant();
    const slot = await runAsSystem('test: free slot', () =>
      prisma.unitSlot.create({
        data: {
          unitId: org.slottedUnitId,
          propertyGroupId: org.propertyGroupId,
          slotLabel: `Bed L${seq}`,
        },
      }),
    );
    const lease = await inOrg(() =>
      leases.create(org.propertyGroupId, org.userId, {
        tenantId: tenant.id,
        unitId: org.slottedUnitId,
        unitSlotId: slot.id,
        leaseType: 'MONTHLY',
        startDate: '2026-11-01',
        endDate: '2027-10-31',
        moveInDate: '2026-11-15',
        billingDay: 1,
        rentAmount: 3300,
        securityDeposit: 3300,
        advanceMonths: 1,
        ...overrides,
      } as never),
    );
    return { lease, tenant, slot };
  };

  describe('the slot requirement is enforced before the database sees it', () => {
    it('rejects a lease on a slotted unit with no slot', async () => {
      const tenant = await newTenant();
      await expect(
        inOrg(() =>
          leases.create(org.propertyGroupId, org.userId, {
            tenantId: tenant.id,
            unitId: org.slottedUnitId,
            leaseType: 'MONTHLY',
            startDate: '2026-11-01',
            rentAmount: 3300,
          } as never),
        ),
      ).rejects.toThrow(/must name which bed slot/);
    });

    it('rejects a slot on a unit leased whole', async () => {
      const tenant = await newTenant();
      await expect(
        inOrg(() =>
          leases.create(org.propertyGroupId, org.userId, {
            tenantId: tenant.id,
            unitId: org.wholeUnitId,
            unitSlotId: org.slotAId,
            leaseType: 'MONTHLY',
            startDate: '2026-11-01',
            rentAmount: 12000,
          } as never),
        ),
      ).rejects.toThrow(/must not name a bed slot/);
    });

    it('rejects a slot belonging to a different unit', async () => {
      // The database trigger also catches this; the service produces a clearer
      // message first. Without either, the lease would satisfy the per-slot
      // index while double-booking the bed it actually occupies.
      const tenant = await newTenant();
      const otherUnit = await runAsSystem('test: second slotted unit', () =>
        prisma.unit.create({
          data: {
            propertyId: org.propertyId,
            propertyGroupId: org.propertyGroupId,
            unitType: 'DORM',
            unitName: `Foreign ${seq}`,
            monthlyRent: 3000,
            occupancyMode: 'SLOTTED',
            capacity: 1,
          },
        }),
      );
      await expect(
        inOrg(() =>
          leases.create(org.propertyGroupId, org.userId, {
            tenantId: tenant.id,
            unitId: otherUnit.id,
            unitSlotId: org.slotAId,
            leaseType: 'MONTHLY',
            startDate: '2026-11-01',
            rentAmount: 3000,
          } as never),
        ),
      ).rejects.toThrow(/does not belong to this unit/);
    });
  });

  describe('DRAFT', () => {
    it('reserves nothing and bills nothing', async () => {
      const { lease, slot } = await draftOnFreeSlot();
      expect(lease.status).toBe('DRAFT');
      expect(lease.invoices).toHaveLength(0);
      expect(lease.availableTransitions.sort()).toEqual(['cancel', 'commit']);

      const after = await inOrg(() =>
        prisma.unitSlot.findUniqueOrThrow({ where: { id: slot.id } }),
      );
      expect(after.status).toBe('AVAILABLE');
    });

    it('lets several drafts target the same bed', async () => {
      // The exclusivity indexes apply from PENDING_MOVE_IN, not DRAFT, so two
      // prospects can be prepared for one bed and only one can commit.
      const { slot } = await draftOnFreeSlot();
      const rival = await newTenant();
      const second = await inOrg(() =>
        leases.create(org.propertyGroupId, org.userId, {
          tenantId: rival.id,
          unitId: org.slottedUnitId,
          unitSlotId: slot.id,
          leaseType: 'MONTHLY',
          startDate: '2026-12-01',
          rentAmount: 3300,
        } as never),
      );
      expect(second.status).toBe('DRAFT');
    });

    it('allocates a per-org lease number', async () => {
      const { lease } = await draftOnFreeSlot();
      expect(lease.leaseNumber).toMatch(/^LSE-2026-\d{4}$/);
    });
  });

  describe('commit', () => {
    it('reserves the slot and issues deposit plus advance, with no rent', async () => {
      const { lease, slot } = await draftOnFreeSlot();
      const committed = await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );

      expect(committed.status).toBe('PENDING_MOVE_IN');
      expect(committed.unitSlot?.status).toBe('RESERVED');

      const invoice = committed.invoices[0];
      expect(invoice.status).toBe('ISSUED');
      expect(invoice.invoiceNumber).toMatch(/^INV-2026-\d{4}$/);
      expect(Number(invoice.total)).toBe(6600);
      expect(invoice.lines.map((l) => l.lineType).sort()).toEqual([
        'ADVANCE_RENT',
        'SECURITY_DEPOSIT',
      ]);
      // This is what lets a lease be signed today for a move-in next month.
      expect(
        committed.invoices
          .flatMap((i) => i.lines)
          .some((l) => l.lineType === 'RENT'),
      ).toBe(false);

      const slotAfter = await inOrg(() =>
        prisma.unitSlot.findUniqueOrThrow({ where: { id: slot.id } }),
      );
      expect(slotAfter.status).toBe('RESERVED');
    });

    it('lets exactly one of two competing commits win', async () => {
      // The v2.1 race: it checked for a conflicting lease in application code
      // outside its own transaction, so both requests could succeed.
      const { lease: first, slot } = await draftOnFreeSlot();
      const rival = await newTenant();
      const second = await inOrg(() =>
        leases.create(org.propertyGroupId, org.userId, {
          tenantId: rival.id,
          unitId: org.slottedUnitId,
          unitSlotId: slot.id,
          leaseType: 'MONTHLY',
          startDate: '2026-12-01',
          rentAmount: 3300,
        } as never),
      );

      const results = await Promise.allSettled([
        inOrg(() =>
          leases.commit(org.propertyGroupId, first.id, org.userId, {}),
        ),
        inOrg(() =>
          leases.commit(org.propertyGroupId, second.id, org.userId, {}),
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    });

    it('refuses a second commit once the bed is held', async () => {
      const { lease, slot } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );

      const rival = await newTenant();
      const second = await inOrg(() =>
        leases.create(org.propertyGroupId, org.userId, {
          tenantId: rival.id,
          unitId: org.slottedUnitId,
          unitSlotId: slot.id,
          leaseType: 'MONTHLY',
          startDate: '2027-01-01',
          rentAmount: 3300,
        } as never),
      );

      await expect(
        inOrg(() =>
          leases.commit(org.propertyGroupId, second.id, org.userId, {}),
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('activate', () => {
    it('seeds the rent schedule and prorates the first invoice', async () => {
      const { lease } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const active = await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-15',
        }),
      );

      expect(active.status).toBe('ACTIVE');
      expect(active.unitSlot?.status).toBe('OCCUPIED');
      expect(active.rentSchedule).toHaveLength(1);
      expect(Number(active.rentSchedule[0].rentAmount)).toBe(3300);

      const draft = active.invoices.find((i) => i.status === 'DRAFT');
      const line = draft?.lines.find((l) => l.lineType === 'PRORATED_RENT');
      expect(line).toBeDefined();
      // 16 of November's 30 days at 3300/month, divided by the period's own
      // length rather than a stub or a fixed 30.
      expect(Number(line?.amount)).toBe(1760);
      expect(line?.description).toContain('16/30 days');
      expect(draft?.periodStart.toISOString().slice(0, 10)).toBe('2026-11-01');
    });

    it('refuses to activate before the lease has started', async () => {
      // Activation sets moveInDate, which drives proration. Letting it land
      // before startDate bills rent for a day the tenancy did not exist —
      // which is exactly what a UTC-derived "today" did in Manila.
      const { lease } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await expect(
        inOrg(() =>
          leases.activate(org.propertyGroupId, lease.id, org.userId, {
            activatedOn: '2026-10-31',
          }),
        ),
      ).rejects.toMatchObject({
        response: { code: 'ACTIVATION_BEFORE_START' },
      });
    });

    it('activates on the start date itself', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const active = await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      expect(active.status).toBe('ACTIVE');
      expect(active.moveInDate.toISOString().slice(0, 10)).toBe('2026-11-01');
    });

    it('bills a full month when move-in lands on the billing anchor', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const active = await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      const draft = active.invoices.find((i) => i.status === 'DRAFT');
      const line = draft?.lines.find((l) => l.lineType === 'RENT');
      expect(line).toBeDefined();
      expect(Number(line?.amount)).toBe(3300);
    });
  });

  describe('rent schedule', () => {
    it('closes the old row rather than rewriting billed history', async () => {
      const { lease } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );

      const result = await inOrg(() =>
        leases.addRentSchedule(lease.id, org.userId, {
          rentAmount: 3600,
          effectiveFrom: '2027-01-01',
          reason: 'Annual escalation',
        }),
      );

      const schedule = result.lease.rentSchedule;
      expect(schedule).toHaveLength(2);
      const [first, second] = schedule;
      expect(Number(first.rentAmount)).toBe(3300);
      expect(first.effectiveUntil?.toISOString().slice(0, 10)).toBe(
        '2026-12-31',
      );
      expect(Number(second.rentAmount)).toBe(3600);
      expect(second.effectiveUntil).toBeNull();
    });

    it('refuses to edit rentAmount directly on a committed lease', async () => {
      const { lease } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await expect(
        inOrg(() => leases.update(lease.id, org.userId, { rentAmount: 9999 })),
      ).rejects.toThrow(/rent-schedule/);
    });
  });

  describe('billing run', () => {
    it('is idempotent: a second pass creates nothing', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );

      const first = await inOrg(() =>
        billingRun.runForOrg(org.propertyGroupId, { asOf: day('2027-02-15') }),
      );
      const second = await inOrg(() =>
        billingRun.runForOrg(org.propertyGroupId, { asOf: day('2027-02-15') }),
      );

      expect(first.invoicesCreated).toBeGreaterThan(0);
      expect(second.invoicesCreated).toBe(0);
      expect(second.invoicesIssued).toBe(0);
      expect(second.lateFeesApplied).toBe(0);
    });

    it('backfills every missed period instead of skipping to today', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      // Pin the commit date: the deposit/advance invoice is stamped with it,
      // and without a pin it lands on the wall-clock day and, once that day
      // reaches 2026-11, is miscounted as a duplicate rent period below.
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {
          committedAt: '2026-10-25',
        }),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      await inOrg(() =>
        billingRun.runForOrg(org.propertyGroupId, { asOf: day('2027-02-15') }),
      );

      const periods = await inOrg(() =>
        prisma.invoice.findMany({
          where: { leaseId: lease.id },
          orderBy: { periodStart: 'asc' },
          select: { periodStart: true },
        }),
      );
      const months = periods
        .map((p) => p.periodStart.toISOString().slice(0, 7))
        .filter((m) => m >= '2026-11');
      expect(months).toEqual(
        expect.arrayContaining(['2026-11', '2026-12', '2027-01', '2027-02']),
      );
      expect(new Set(months).size).toBe(months.length);
    });

    it('expires a lease whose term has passed and frees the bed', async () => {
      // The transition v2.1 could never reach: with no endDate there was
      // nothing to compare, so leases billed forever and beds never freed.
      const { lease, slot } = await draftOnFreeSlot({
        moveInDate: '2026-11-01',
        endDate: '2026-12-31',
      });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );

      const report = await inOrg(() =>
        billingRun.runForOrg(org.propertyGroupId, { asOf: day('2027-01-15') }),
      );
      expect(report.leasesExpired).toBeGreaterThan(0);

      const after = await inOrg(() => leases.findOne(lease.id));
      expect(after.status).toBe('EXPIRED');
      expect(after.moveOutDate?.toISOString().slice(0, 10)).toBe('2026-12-31');

      const slotAfter = await inOrg(() =>
        prisma.unitSlot.findUniqueOrThrow({ where: { id: slot.id } }),
      );
      expect(slotAfter.status).toBe('AVAILABLE');
    });

    it('marks an unpaid invoice overdue after due plus grace, once', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      await inOrg(() =>
        billingRun.runForOrg(org.propertyGroupId, { asOf: day('2026-11-05') }),
      );
      const report = await inOrg(() =>
        billingRun.runForOrg(org.propertyGroupId, { asOf: day('2026-12-20') }),
      );

      expect(report.invoicesMarkedOverdue).toBeGreaterThan(0);

      const overdue = await inOrg(() =>
        prisma.invoice.findMany({
          where: { leaseId: lease.id, status: 'OVERDUE' },
          include: { lines: true },
        }),
      );
      expect(overdue.length).toBeGreaterThan(0);
      for (const invoice of overdue) {
        const fees = invoice.lines.filter((l) => l.lineType === 'LATE_FEE');
        expect(fees.length).toBeLessThanOrEqual(1);
      }
    });
  });

  describe('invoice immutability', () => {
    it('freezes lines once issued and credits instead', async () => {
      const { lease } = await draftOnFreeSlot();
      const committed = await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const invoiceId = committed.invoices[0].id;

      await expect(
        inOrg(() =>
          invoices.addLine(invoiceId, org.userId, {
            lineType: 'ADJUSTMENT',
            description: 'Should be refused',
            unitRate: 100,
          } as never),
        ),
      ).rejects.toThrow(ConflictException);

      const credited = await inOrg(() =>
        invoices.credit(org.propertyGroupId, invoiceId, org.userId, {
          amount: 500,
          reason: 'Goodwill adjustment',
        }),
      );

      // The credit lands on a different, still-open invoice.
      expect(credited.id).not.toBe(invoiceId);
      const creditLine = credited.lines.find((l) => l.lineType === 'CREDIT');
      expect(creditLine).toBeDefined();
      expect(Number(creditLine?.amount)).toBe(-500);
    });

    it('refuses a credit larger than the invoice it corrects', async () => {
      const { lease } = await draftOnFreeSlot();
      const committed = await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await expect(
        inOrg(() =>
          invoices.credit(
            org.propertyGroupId,
            committed.invoices[0].id,
            org.userId,
            {
              amount: 999_999,
              reason: 'Too much',
            },
          ),
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('refuses to void an invoice with money against it', async () => {
      const { lease } = await draftOnFreeSlot();
      const committed = await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const invoiceId = committed.invoices[0].id;

      await inOrg(() =>
        payments.record(org.propertyGroupId, org.userId, {
          leaseId: lease.id,
          amount: 100,
          method: 'CASH',
        } as never),
      );

      await expect(
        inOrg(() =>
          invoices.void(invoiceId, org.userId, { reason: 'Should be refused' }),
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('reports which contributors are registered', () => {
      expect(assembly.registeredContributors).toEqual([
        'rent',
        'advance-rent',
        'addon-flat',
        'utility-shares',
      ]);
    });
  });

  describe('advance rent', () => {
    it('is applied as a credit on the first rent invoice, deposit untouched', async () => {
      // Move-in on the 15th: November rent is prorated to 16/30 of 3300 = 1760,
      // and the 3300 advance covers it, leaving 1540 for the next invoice.
      const { lease } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const active = await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-15',
        }),
      );
      const draft = active.invoices.find((i) => i.status === 'DRAFT')!;
      const credit = draft.lines.find((l) => l.lineType === 'CREDIT');
      expect(Number(credit?.amount)).toBe(-1760);
      expect(credit?.sourceType).toBe('advance_rent_credit');
      expect(Number(draft.total)).toBe(0);
      expect(draft.lines.some((l) => l.lineType === 'SECURITY_DEPOSIT')).toBe(
        false,
      );
    });
  });

  describe('payments as receipts', () => {
    const settledLease = async () => {
      const { lease } = await draftOnFreeSlot();
      const committed = await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      return { lease, invoice: committed.invoices[0] };
    };

    it('allocates a partial payment and leaves the rest owed', async () => {
      const { lease, invoice } = await settledLease();
      const payment = await inOrg(() =>
        payments.record(org.propertyGroupId, org.userId, {
          leaseId: lease.id,
          amount: 2000,
          method: 'GCASH',
          reference: 'PARTIAL-1',
        } as never),
      );

      expect(payment.allocations).toHaveLength(1);
      expect(payment.unallocatedAmount).toBe(0);

      const after = await inOrg(() => invoices.findOne(invoice.id));
      expect(after.status).toBe('PARTIAL');
      expect(Number(after.balance)).toBe(4600);
      expect(Number(after.amountPaid)).toBe(2000);
    });

    it('marks an invoice PAID when settled exactly', async () => {
      const { lease, invoice } = await settledLease();
      await inOrg(() =>
        payments.record(org.propertyGroupId, org.userId, {
          leaseId: lease.id,
          amount: 6600,
          method: 'BANK_TRANSFER',
        } as never),
      );
      const after = await inOrg(() => invoices.findOne(invoice.id));
      expect(after.status).toBe('PAID');
      expect(Number(after.balance)).toBe(0);
    });

    it('leaves an overpayment unallocated as a credit', async () => {
      // Not forced onto an invoice: it stays recoverable.
      const { lease } = await settledLease();
      const payment = await inOrg(() =>
        payments.record(org.propertyGroupId, org.userId, {
          leaseId: lease.id,
          amount: 10_000,
          method: 'CASH',
        } as never),
      );
      expect(payment.allocatedAmount).toBe(6600);
      expect(payment.unallocatedAmount).toBe(3400);
    });

    it('returns the original receipt for a repeated idempotency key', async () => {
      const { lease } = await settledLease();
      const key = `idem-${org.slug}-${Date.now()}`;
      const first = await inOrg(() =>
        payments.record(
          org.propertyGroupId,
          org.userId,
          { leaseId: lease.id, amount: 500, method: 'CASH' } as never,
          key,
        ),
      );
      const retry = await inOrg(() =>
        payments.record(
          org.propertyGroupId,
          org.userId,
          { leaseId: lease.id, amount: 500, method: 'CASH' } as never,
          key,
        ),
      );
      expect(retry.id).toBe(first.id);

      const count = await inOrg(() =>
        prisma.payment.count({ where: { leaseId: lease.id } }),
      );
      expect(count).toBe(1);
    });

    it('refuses an allocation beyond what the invoice still owes', async () => {
      const { lease, invoice } = await settledLease();
      await expect(
        inOrg(() =>
          payments.record(org.propertyGroupId, org.userId, {
            leaseId: lease.id,
            amount: 1000,
            method: 'CASH',
            allocations: [{ invoiceId: invoice.id, amount: 1000_000 }],
          } as never),
        ),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('reverses allocations on refund so the invoice is owed again', async () => {
      const { lease, invoice } = await settledLease();
      const payment = await inOrg(() =>
        payments.record(org.propertyGroupId, org.userId, {
          leaseId: lease.id,
          amount: 6600,
          method: 'GCASH',
        } as never),
      );
      expect((await inOrg(() => invoices.findOne(invoice.id))).status).toBe(
        'PAID',
      );

      const refunded = await inOrg(() =>
        payments.refund(payment.id, org.userId, {
          reason: 'Duplicate transfer',
        }),
      );
      expect(refunded.status).toBe('REFUNDED');
      expect(refunded.allocations).toHaveLength(0);

      const after = await inOrg(() => invoices.findOne(invoice.id));
      expect(Number(after.balance)).toBe(6600);
      expect(after.status).not.toBe('PAID');
    });

    it('re-allocates across invoices and recomputes both', async () => {
      // No advance here: with one, the first rent invoice is covered by it and
      // owes nothing, so there would be nothing to re-allocate money onto.
      const { lease } = await draftOnFreeSlot({ advanceMonths: 0 });
      const committed = await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      const depositInvoice = committed.invoices[0];

      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-15',
        }),
      );
      const rentDraft = (
        await inOrg(() => leases.findOne(lease.id))
      ).invoices.find((i) => i.status === 'DRAFT')!;
      const rentInvoice = await inOrg(() =>
        invoices.issue(rentDraft.id, org.userId),
      );

      const payment = await inOrg(() =>
        payments.record(org.propertyGroupId, org.userId, {
          leaseId: lease.id,
          amount: 1000,
          method: 'CASH',
          allocations: [{ invoiceId: depositInvoice.id, amount: 1000 }],
        } as never),
      );
      expect(payment.allocations[0].invoice.id).toBe(depositInvoice.id);

      await inOrg(() =>
        payments.reallocate(org.propertyGroupId, payment.id, org.userId, {
          allocations: [{ invoiceId: rentInvoice.id, amount: 1000 }],
        }),
      );

      const deposit = await inOrg(() => invoices.findOne(depositInvoice.id));
      const rent = await inOrg(() => invoices.findOne(rentInvoice.id));
      expect(Number(deposit.amountPaid)).toBe(0);
      expect(Number(rent.amountPaid)).toBe(1000);
    });
  });

  describe('deposits and the close gate', () => {
    const endedLease = async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      await inOrg(() =>
        deposits.addEntry(lease.id, org.userId, {
          entryType: 'COLLECTED',
          amount: 3300,
          reason: 'Security deposit received',
        } as never),
      );
      await inOrg(() =>
        leases.terminate(org.propertyGroupId, lease.id, org.userId, {
          terminationReason: 'TENANT_NOTICE',
          effectiveDate: '2026-11-30',
        } as never),
      );
      return lease;
    };

    it('blocks close at 422 while the ledger is not zero', async () => {
      const lease = await endedLease();
      await expect(
        inOrg(() => leases.close(lease.id, org.userId, {})),
      ).rejects.toThrow(UnprocessableEntityException);

      const ledger = await inOrg(() => deposits.getLedger(lease.id));
      expect(ledger.balance).toBe(3300);
      expect(ledger.isResolved).toBe(false);
    });

    it('closes once the balance is resolved', async () => {
      const lease = await endedLease();
      await inOrg(() =>
        deposits.addEntry(lease.id, org.userId, {
          entryType: 'REFUND',
          amount: 3300,
          reason: 'Refunded to tenant',
        } as never),
      );
      const closed = await inOrg(() => leases.close(lease.id, org.userId, {}));
      expect(closed.status).toBe('CLOSED');
    });

    it('derives the sign from the entry type', async () => {
      const lease = await endedLease();
      const result = await inOrg(() =>
        deposits.addEntry(lease.id, org.userId, {
          entryType: 'DEDUCTION',
          amount: 800,
          reason: 'Repainting',
        } as never),
      );
      const deduction = result.entries.find((e) => e.entryType === 'DEDUCTION');
      expect(Number(deduction?.amount)).toBe(-800);
      expect(result.balance).toBe(2500);
    });

    it('refuses an outflow beyond the balance', async () => {
      const lease = await endedLease();
      await expect(
        inOrg(() =>
          deposits.addEntry(lease.id, org.userId, {
            entryType: 'REFUND',
            amount: 99_999,
            reason: 'Too much',
          } as never),
        ),
      ).rejects.toThrow(/balance/);
    });

    it('requires a target for APPLIED_TO_RENT and CARRIED_FORWARD', async () => {
      const lease = await endedLease();
      await expect(
        inOrg(() =>
          deposits.addEntry(lease.id, org.userId, {
            entryType: 'APPLIED_TO_RENT',
            amount: 100,
            reason: 'No invoice named',
          } as never),
        ),
      ).rejects.toThrow(/invoice/);
      await expect(
        inOrg(() =>
          deposits.addEntry(lease.id, org.userId, {
            entryType: 'CARRIED_FORWARD',
            amount: 100,
            reason: 'No successor named',
          } as never),
        ),
      ).rejects.toThrow(/successor/);
    });

    it('lists ended leases whose deposit is unresolved', async () => {
      const lease = await endedLease();
      const pending = await inOrg(() => deposits.pendingSettlements());
      const row = pending.find((l) => l.id === lease.id);
      expect(row).toBeDefined();
      expect(row?.canClose).toBe(false);
      expect(row?.depositBalance).toBe(3300);
    });

    it('records a move-out inspection with itemized findings', async () => {
      const lease = await endedLease();
      const inspection = await inOrg(() =>
        deposits.recordInspection(lease.id, org.userId, {
          items: [
            {
              area: 'Bedroom',
              condition: 'DAMAGED',
              damageNote: 'Scuffed wall',
              proposedDeduction: 800,
            },
          ],
          photoUrls: ['s3://renthub-test/wall.jpg'],
        } as never),
      );
      expect(inspection.items).toHaveLength(1);
      // Recording findings does not itself move money.
      const ledger = await inOrg(() => deposits.getLedger(lease.id));
      expect(ledger.balance).toBe(3300);
    });
  });

  describe('terminate, cancel and renew', () => {
    it('prorates the final period and adds a termination fee', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );

      const terminated = await inOrg(() =>
        leases.terminate(org.propertyGroupId, lease.id, org.userId, {
          terminationReason: 'BREACH',
          effectiveDate: '2026-11-15',
          terminationFee: 1650,
        } as never),
      );

      expect(terminated.status).toBe('TERMINATED');
      expect(terminated.terminationReason).toBe('BREACH');
      expect(terminated.moveOutDate?.toISOString().slice(0, 10)).toBe(
        '2026-11-15',
      );

      const lines = terminated.invoices.flatMap((i) => i.lines);
      const fee = lines.find((l) => l.lineType === 'TERMINATION_FEE');
      expect(Number(fee?.amount)).toBe(1650);

      // Rent stops on the day the tenant leaves: 15 of November's 30 days.
      const rent = lines.find((l) => l.lineType === 'PRORATED_RENT');
      expect(Number(rent?.amount)).toBe(1650);
    });

    it('cancels before move-in, releases the bed and voids the invoice', async () => {
      const { lease, slot } = await draftOnFreeSlot();
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );

      const cancelled = await inOrg(() =>
        leases.cancel(lease.id, org.userId, { reason: 'Tenant withdrew' }),
      );
      expect(cancelled.status).toBe('CANCELLED');
      expect(cancelled.invoices.every((i) => i.status === 'VOID')).toBe(true);

      const slotAfter = await inOrg(() =>
        prisma.unitSlot.findUniqueOrThrow({ where: { id: slot.id } }),
      );
      expect(slotAfter.status).toBe('AVAILABLE');
    });

    it('renews by carrying the deposit forward rather than re-collecting', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      await inOrg(() =>
        deposits.addEntry(lease.id, org.userId, {
          entryType: 'COLLECTED',
          amount: 3300,
          reason: 'Security deposit received',
        } as never),
      );

      const successor = await inOrg(() =>
        leases.renew(org.propertyGroupId, lease.id, org.userId, {
          startDate: '2027-11-01',
          endDate: '2028-10-31',
          rentAmount: 3600,
        } as never),
      );

      expect(successor.status).toBe('DRAFT');
      expect(successor.renewedFromLeaseId).toBe(lease.id);
      // Not re-collected: the balance moved across, and both ledgers balance.
      expect(successor.depositBalance).toBe(3300);
      const predecessor = await inOrg(() => leases.findOne(lease.id));
      expect(predecessor.depositBalance).toBe(0);
      expect(
        predecessor.depositLedger.some(
          (e) => e.entryType === 'CARRIED_FORWARD',
        ),
      ).toBe(true);
    });

    it('refuses to renew the same lease twice', async () => {
      const { lease } = await draftOnFreeSlot({ moveInDate: '2026-11-01' });
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await inOrg(() =>
        leases.activate(org.propertyGroupId, lease.id, org.userId, {
          activatedOn: '2026-11-01',
        }),
      );
      await inOrg(() =>
        leases.renew(org.propertyGroupId, lease.id, org.userId, {
          startDate: '2027-11-01',
        } as never),
      );
      await expect(
        inOrg(() =>
          leases.renew(org.propertyGroupId, lease.id, org.userId, {
            startDate: '2027-11-01',
          } as never),
        ),
      ).rejects.toThrow(/already renewed/);
    });
  });

  describe('optimistic locking', () => {
    it('rejects a stale write rather than clobbering a concurrent edit', async () => {
      const { lease } = await draftOnFreeSlot();
      // Two commits from the same read: the second sees a bumped version.
      await inOrg(() =>
        leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
      );
      await expect(
        inOrg(() =>
          leases.commit(org.propertyGroupId, lease.id, org.userId, {}),
        ),
      ).rejects.toThrow(ConflictException);
    });
  });
});
