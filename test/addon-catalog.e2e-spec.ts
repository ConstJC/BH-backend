import { Test } from '@nestjs/testing';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AddonCatalogService } from '../src/addons/addon-catalog.service';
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
 * The add-on catalog's two-audience contract.
 *
 * One table serves platform-wide definitions (propertyGroupId NULL) and each
 * organization's own. Every assertion here is about the boundary between
 * them — reads that must cross it, writes that must not.
 */
/**
 * Prefix on every catalog row these tests create.
 *
 * Platform rows have a NULL propertyGroupId, so destroyOrgGraph's cascade never
 * reaches them — an interrupted run would otherwise leave them in the catalog
 * of every organization. scripts/clean-test-fixtures.ts sweeps this prefix.
 */
const TEST_ADDON_PREFIX = '[test] ';

describe('add-on catalog', () => {
  let prisma: PrismaService;
  let addons: AddonCatalogService;
  let orgA: OrgGraph;
  let orgB: OrgGraph;
  let platformId: string;

  const inA = <T>(fn: () => Promise<T>) =>
    runInOrgScope(orgA.propertyGroupId, fn);
  const inB = <T>(fn: () => Promise<T>) =>
    runInOrgScope(orgB.propertyGroupId, fn);

  /**
   * Raw DELETE, because the scope extension refuses a hard delete on any
   * soft-deletable model — correctly, since a catalog row is referenced by
   * every invoice line it produced. Test rows have no such references.
   */
  const hardDelete = (id: string) =>
    runAsSystem(
      'test cleanup',
      () => prisma.$executeRaw`DELETE FROM unit_addon_catalog WHERE id = ${id}`,
    );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    prisma = moduleRef.get(PrismaService, { strict: false });
    addons = moduleRef.get(AddonCatalogService, { strict: false });

    await prisma.$connect();
    orgA = await createOrgGraph(prisma, 'addon-a');
    orgB = await createOrgGraph(prisma, 'addon-b');

    const created = await addons.createForPlatform(orgA.adminUserId, {
      name: `${TEST_ADDON_PREFIX}Electricity ${orgA.slug}`,
      category: 'utility',
      billingType: 'METERED',
      unitOfMeasure: 'kWh',
      defaultRate: 12.5,
    });
    platformId = created.id;
  }, 180_000);

  afterAll(async () => {
    if (platformId) await hardDelete(platformId);
    if (orgA) await destroyOrgGraph(prisma, orgA);
    if (orgB) await destroyOrgGraph(prisma, orgB);
    await prisma.onModuleDestroy();
  }, 60_000);

  describe('what each audience can see', () => {
    it('gives an organization the platform entries alongside its own', async () => {
      const { data } = await inA(() =>
        addons.findAllForOrg(orgA.propertyGroupId, { limit: 100 }),
      );
      const ids = data.map((row) => row.id);
      expect(ids).toContain(platformId);
      expect(ids).toContain(orgA.orgAddonCatalogId);
      expect(data.find((row) => row.id === platformId)?.isPlatform).toBe(true);
      expect(
        data.find((row) => row.id === orgA.orgAddonCatalogId)?.isPlatform,
      ).toBe(false);
    });

    it("hides another organization's custom entries", async () => {
      const { data } = await inB(() =>
        addons.findAllForOrg(orgB.propertyGroupId, { limit: 100 }),
      );
      const ids = data.map((row) => row.id);
      expect(ids).toContain(platformId);
      expect(ids).not.toContain(orgA.orgAddonCatalogId);
    });

    it('lists platform entries only for the admin view', async () => {
      const { data } = await addons.findAllForPlatform({ limit: 100 });
      expect(data.every((row) => row.propertyGroupId === null)).toBe(true);
      expect(data.map((row) => row.id)).toContain(platformId);
    });

    it('sorts platform entries ahead of the org’s own', async () => {
      const { data } = await inA(() =>
        addons.findAllForOrg(orgA.propertyGroupId, { limit: 100 }),
      );
      const firstOwn = data.findIndex((row) => !row.isPlatform);
      const lastPlatform = data.map((row) => row.isPlatform).lastIndexOf(true);
      // Postgres sorts NULLs last on ASC, so this fails without nulls: 'first'.
      if (firstOwn !== -1 && lastPlatform !== -1) {
        expect(lastPlatform).toBeLessThan(firstOwn);
      }
    });
  });

  describe('who may write what', () => {
    it('lets an organization create and update its own entry', async () => {
      const created = await inA(() =>
        addons.createForOrg(orgA.propertyGroupId, orgA.userId, {
          name: `${TEST_ADDON_PREFIX}Laundry ${orgA.slug}`,
          category: 'laundry',
          billingType: 'METERED',
          unitOfMeasure: 'load',
          defaultRate: 75,
        }),
      );
      expect(created.propertyGroupId).toBe(orgA.propertyGroupId);

      const updated = await inA(() =>
        addons.updateForOrg(orgA.propertyGroupId, created.id, orgA.userId, {
          defaultRate: 80,
        }),
      );
      expect(Number(updated.defaultRate)).toBe(80);

      await hardDelete(created.id);
    });

    it('refuses to let an organization edit a platform entry', async () => {
      await expect(
        inA(() =>
          addons.updateForOrg(orgA.propertyGroupId, platformId, orgA.userId, {
            defaultRate: 1,
          }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("cannot reach another organization's entry at all", async () => {
      // Not a 403 but a 404: the scope extension has already hidden the row,
      // so org B cannot even learn that it exists.
      await expect(
        inB(() =>
          addons.updateForOrg(
            orgB.propertyGroupId,
            orgA.orgAddonCatalogId,
            orgB.userId,
            { defaultRate: 1 },
          ),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('lets the admin update a platform entry', async () => {
      const updated = await addons.updateForPlatform(
        platformId,
        orgA.adminUserId,
        { defaultRate: 13.75 },
      );
      expect(Number(updated.defaultRate)).toBe(13.75);
    });
  });

  describe('billing type coherence', () => {
    it('rejects a unit of measure on a non-metered add-on', async () => {
      await expect(
        inA(() =>
          addons.createForOrg(orgA.propertyGroupId, orgA.userId, {
            name: `${TEST_ADDON_PREFIX}Parking ${orgA.slug}`,
            category: 'parking',
            billingType: 'FLAT_FEE',
            unitOfMeasure: 'slot',
          }),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects a metered add-on with no unit of measure', async () => {
      await expect(
        inA(() =>
          addons.createForOrg(orgA.propertyGroupId, orgA.userId, {
            name: `${TEST_ADDON_PREFIX}Water ${orgA.slug}`,
            category: 'utility',
            billingType: 'METERED',
          }),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('catches the same contradiction introduced by an update', async () => {
      await expect(
        addons.updateForPlatform(platformId, orgA.adminUserId, {
          billingType: 'FLAT_FEE',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('retiring rather than deleting', () => {
    it('drops a retired entry from the org picker but keeps it for the admin', async () => {
      const created = await inA(() =>
        addons.createForOrg(orgA.propertyGroupId, orgA.userId, {
          name: `${TEST_ADDON_PREFIX}Pet fee ${orgA.slug}`,
          category: 'pet',
          billingType: 'FLAT_FEE',
          defaultRate: 500,
        }),
      );

      await inA(() =>
        addons.updateForOrg(orgA.propertyGroupId, created.id, orgA.userId, {
          isActive: false,
        }),
      );

      const picker = await inA(() =>
        addons.findAllForOrg(orgA.propertyGroupId, { limit: 100 }),
      );
      expect(picker.data.map((row) => row.id)).not.toContain(created.id);

      // Asking for it explicitly still finds it — a past invoice line refers
      // to this row, so it must stay reachable.
      const retired = await inA(() =>
        addons.findAllForOrg(orgA.propertyGroupId, {
          limit: 100,
          isActive: 'false',
        }),
      );
      expect(retired.data.map((row) => row.id)).toContain(created.id);

      await hardDelete(created.id);
    });

    it('keeps a retired platform entry in the admin view so it can be restored', async () => {
      await addons.updateForPlatform(platformId, orgA.adminUserId, {
        isActive: false,
      });

      const { data } = await addons.findAllForPlatform({ limit: 100 });
      expect(data.map((row) => row.id)).toContain(platformId);

      await addons.updateForPlatform(platformId, orgA.adminUserId, {
        isActive: true,
      });
    });
  });
});
