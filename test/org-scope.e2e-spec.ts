import { PrismaService } from '../src/prisma/prisma.service';
import {
  MissingOrgScopeError,
  HardDeleteError,
} from '../src/prisma/prisma-scope.extension';
import {
  runAsSystem,
  runInOrgScope,
} from '../src/common/scope/org-scope.context';
import {
  createOrgGraph,
  destroyOrgGraph,
  scopedRowsOf,
  viewRowsOf,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

/**
 * Gate 1: "Cross-org access test suite passes for every scoped model."
 *
 * Two organizations are built with a row in every scoped table, then each is
 * probed from the other's scope. The suite is driven off the fixture's model
 * map rather than a hand-written list, so a new scoped model is covered as soon
 * as the fixture creates a row for it.
 */
describe('organization scoping (Prisma extension)', () => {
  let prisma: PrismaService;
  let orgA: OrgGraph;
  let orgB: OrgGraph;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    orgA = await createOrgGraph(prisma, 'alpha');
    orgB = await createOrgGraph(prisma, 'bravo');
  }, 60_000);

  afterAll(async () => {
    if (orgA) await destroyOrgGraph(prisma, orgA);
    if (orgB) await destroyOrgGraph(prisma, orgB);
    await prisma.onModuleDestroy();
  }, 60_000);

  describe('a query with no scope fails loudly', () => {
    it('throws rather than returning another org’s rows', async () => {
      await expect(prisma.lease.findMany()).rejects.toThrow(
        MissingOrgScopeError,
      );
    });

    it('leaves genuinely global models alone', async () => {
      // Users and the plan catalog are not org-scoped, so they still work.
      await expect(prisma.subscriptionPlan.count()).resolves.toBeGreaterThan(0);
    });
  });

  describe('every scoped model is invisible across organizations', () => {
    const models = Object.keys(scopedRowsOf({} as OrgGraph));

    it.each(models)('%s: findMany from org B excludes org A', async (model) => {
      const aIds = scopedRowsOf(orgA)[model];
      const rows = await runInOrgScope(orgB.propertyGroupId, () =>
        (
          prisma as never as Record<
            string,
            { findMany: (a?: unknown) => Promise<{ id: string }[]> }
          >
        )[model].findMany(),
      );
      const leaked = rows.filter((row) => aIds.includes(row.id));
      expect(leaked).toEqual([]);
      // And the probe is meaningful: org B really does have its own rows.
      expect(rows.length).toBeGreaterThan(0);
    });

    it.each(models)(
      '%s: findUnique on org A’s id returns null in org B',
      async (model) => {
        const aId = scopedRowsOf(orgA)[model][0];
        const row = await runInOrgScope(orgB.propertyGroupId, () =>
          (
            prisma as never as Record<
              string,
              { findUnique: (a: unknown) => Promise<unknown> }
            >
          )[model].findUnique({ where: { id: aId } }),
        );
        expect(row).toBeNull();
      },
    );

    it.each(models)(
      '%s: updateMany from org B cannot touch org A',
      async (model) => {
        const aId = scopedRowsOf(orgA)[model][0];
        const result = await runInOrgScope(orgB.propertyGroupId, () =>
          (
            prisma as never as Record<
              string,
              { updateMany: (a: unknown) => Promise<{ count: number }> }
            >
          )[model].updateMany({
            where: { id: aId },
            data: { version: 999 },
          }),
        );
        expect(result.count).toBe(0);
      },
    );

    it.each(models)('%s: org A can still see its own rows', async (model) => {
      const aIds = scopedRowsOf(orgA)[model];
      const rows = await runInOrgScope(orgA.propertyGroupId, () =>
        (
          prisma as never as Record<
            string,
            { findMany: () => Promise<{ id: string }[]> }
          >
        )[model].findMany(),
      );
      const seen = rows.map((row) => row.id);
      for (const id of aIds) {
        expect(seen).toContain(id);
      }
    });
  });

  describe('the read-only views are scoped too', () => {
    const views = Object.keys(viewRowsOf({} as OrgGraph));

    it.each(views)('%s: org B sees none of org A’s rows', async (view) => {
      const aIds = viewRowsOf(orgA)[view];
      const rows = await runInOrgScope(orgB.propertyGroupId, () =>
        (
          prisma as never as Record<
            string,
            { findMany: () => Promise<{ id: string }[]> }
          >
        )[view].findMany(),
      );
      expect(rows.filter((row) => aIds.includes(row.id))).toEqual([]);
      expect(rows.length).toBeGreaterThan(0);
    });

    it('exposes the generated columns Prisma cannot select from the table', async () => {
      const [balance] = await runInOrgScope(orgA.propertyGroupId, () =>
        prisma.invoiceBalanceView.findMany({ where: { id: orgA.invoiceId } }),
      );
      // total 12000 - amountPaid 5000
      expect(Number(balance.balance)).toBe(7000);

      const [reading] = await runInOrgScope(orgA.propertyGroupId, () =>
        prisma.utilityReadingView.findMany({ where: { id: orgA.readingId } }),
      );
      expect(Number(reading.unitsConsumed)).toBe(142);
      expect(Number(reading.amountComputed)).toBe(1633);
    });

    it('refuses writes to a view', async () => {
      await expect(
        runInOrgScope(orgA.propertyGroupId, () =>
          (
            prisma as never as Record<
              string,
              { deleteMany: (a?: unknown) => Promise<unknown> }
            >
          ).invoiceBalanceView.deleteMany({}),
        ),
      ).rejects.toThrow(/read-only view/);
    });
  });

  describe('the ROOT model resolves to the scope itself', () => {
    it('org B sees only its own property group', async () => {
      const groups = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.propertyGroup.findMany(),
      );
      expect(groups.map((g) => g.id)).toEqual([orgB.propertyGroupId]);
    });

    it('org B cannot read org A’s property group by id', async () => {
      const group = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.propertyGroup.findUnique({
          where: { id: orgA.propertyGroupId },
        }),
      );
      expect(group).toBeNull();
    });
  });

  describe('SHARED models expose platform rows but protect org rows', () => {
    let platformCatalogId: string;

    beforeAll(async () => {
      const platform = await runAsSystem('test: platform add-on catalog', () =>
        prisma.unitAddonCatalog.create({
          data: {
            propertyGroupId: null,
            name: 'Platform Electricity (scope test)',
            category: 'utility',
            billingType: 'METERED',
            unitOfMeasure: 'kWh',
            defaultRate: 11.5,
          },
        }),
      );
      platformCatalogId = platform.id;
    });

    afterAll(async () => {
      await runAsSystem(
        'test cleanup',
        () =>
          prisma.$executeRaw`DELETE FROM unit_addon_catalog WHERE id = ${platformCatalogId}`,
      );
    });

    it('an org sees platform-wide entries plus its own, and nobody else’s', async () => {
      const rows = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.unitAddonCatalog.findMany(),
      );
      const ids = rows.map((r) => r.id);
      expect(ids).toContain(platformCatalogId);
      expect(ids).toContain(orgB.orgAddonCatalogId);
      expect(ids).not.toContain(orgA.orgAddonCatalogId);
    });

    it('an org cannot edit a platform-wide entry — org-owned entries only', async () => {
      const result = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.unitAddonCatalog.updateMany({
          where: { id: platformCatalogId },
          data: { defaultRate: 999 },
        }),
      );
      expect(result.count).toBe(0);
    });
  });

  describe('creates are stamped with the current scope', () => {
    it('a create that omits propertyGroupId still lands in the caller’s org', async () => {
      const created = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.property.create({
          data: {
            propertyType: 'CONDO',
            propertyName: 'Stamped by the extension',
            addressLine: '2 Test Street',
            city: 'Mandaue',
          } as never,
        }),
      );
      expect(created.propertyGroupId).toBe(orgB.propertyGroupId);
      await runAsSystem(
        'test cleanup',
        () =>
          prisma.$executeRaw`DELETE FROM properties WHERE id = ${created.id}`,
      );
    });

    it('a create that claims another org is overridden, not honoured', async () => {
      const created = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.property.create({
          data: {
            propertyGroupId: orgA.propertyGroupId,
            propertyType: 'CONDO',
            propertyName: 'Attempted cross-org insert',
            addressLine: '3 Test Street',
            city: 'Lapu-Lapu',
          },
        }),
      );
      expect(created.propertyGroupId).toBe(orgB.propertyGroupId);
      await runAsSystem(
        'test cleanup',
        () =>
          prisma.$executeRaw`DELETE FROM properties WHERE id = ${created.id}`,
      );
    });
  });

  describe('soft deletes are excluded by the extension, not by hand', () => {
    it('a soft-deleted row disappears from reads without any filter', async () => {
      const tenant = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.tenant.create({
          data: {
            firstName: 'Soft',
            lastName: 'Deleted',
            phone: '09170000999',
            email: 'soft-deleted@example.test',
          } as never,
        }),
      );

      await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.tenant.update({
          where: { id: tenant.id },
          data: { deletedAt: new Date() },
        }),
      );

      const found = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.tenant.findUnique({ where: { id: tenant.id } }),
      );
      expect(found).toBeNull();

      // An explicit deletedAt filter still wins, so restore and audit paths work.
      const includingDeleted = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.tenant.findFirst({
          where: { id: tenant.id, deletedAt: { not: null } },
        }),
      );
      expect(includingDeleted?.id).toBe(tenant.id);

      await runAsSystem(
        'test cleanup',
        () => prisma.$executeRaw`DELETE FROM tenants WHERE id = ${tenant.id}`,
      );
    });

    it('refuses a hard delete on a soft-deletable model', async () => {
      await expect(
        runInOrgScope(orgB.propertyGroupId, () =>
          prisma.tenant.delete({ where: { id: orgB.tenantId } }),
        ),
      ).rejects.toThrow(HardDeleteError);
    });

    it('still allows hard deletes where they are correct', async () => {
      // Refresh tokens carry no deletedAt: rotation must really remove them.
      const token = await prisma.refreshToken.create({
        data: {
          token: `scope-test-${Date.now()}`,
          userId: orgB.userId,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      await expect(
        prisma.refreshToken.delete({ where: { id: token.id } }),
      ).resolves.toMatchObject({ id: token.id });
    });
  });

  describe('scope survives into interactive transactions', () => {
    it('a query inside $transaction is scoped', async () => {
      const rows = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.$transaction(async (tx) => tx.lease.findMany()),
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r) => r.id)).not.toContain(orgA.leaseId);
    });

    it('a cross-org read inside $transaction still returns nothing', async () => {
      const row = await runInOrgScope(orgB.propertyGroupId, () =>
        prisma.$transaction(async (tx) =>
          tx.lease.findUnique({ where: { id: orgA.leaseId } }),
        ),
      );
      expect(row).toBeNull();
    });
  });

  describe('system scope is the only way across organizations', () => {
    it('sees both organizations when a reason is given', async () => {
      const ids = await runAsSystem('test: platform-wide lease read', () =>
        prisma.lease.findMany({ select: { id: true } }),
      );
      const seen = ids.map((r) => r.id);
      expect(seen).toContain(orgA.leaseId);
      expect(seen).toContain(orgB.leaseId);
    });

    it('still excludes soft-deleted rows', async () => {
      const lease = await runAsSystem('test: soft delete a lease', async () => {
        const created = await prisma.lease.create({
          data: {
            propertyGroupId: orgB.propertyGroupId,
            propertyId: orgB.propertyId,
            tenantId: orgB.tenantId,
            unitId: orgB.slottedUnitId,
            unitSlotId: orgB.slotBId,
            leaseNumber: 'LSE-bravo-003',
            status: 'DRAFT',
            leaseType: 'MONTHLY',
            startDate: new Date('2026-11-01T00:00:00.000Z'),
            moveInDate: new Date('2026-11-01T00:00:00.000Z'),
            rentAmount: 3500,
          },
        });
        await prisma.lease.update({
          where: { id: created.id },
          data: { deletedAt: new Date() },
        });
        return created;
      });

      const found = await runAsSystem('test: read back', () =>
        prisma.lease.findUnique({ where: { id: lease.id } }),
      );
      expect(found).toBeNull();

      await runAsSystem(
        'test cleanup',
        () => prisma.$executeRaw`DELETE FROM leases WHERE id = ${lease.id}`,
      );
    });
  });
});
