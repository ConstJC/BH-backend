import {
  menuCatalogSeed,
  permissionCatalogSeed,
  planMenuMatrix,
  planPermissionMatrix,
  planSeedRecords,
} from '../../../prisma/reference-data';
import { PERMISSION_CODES } from '../../access-control/constants/permission-codes';
import { MENU_CODES } from '../../access-control/constants/menu-codes';

/**
 * The plan catalog is data in one file and behavior in many: guards ask for
 * permission codes, the sidebar for menu codes, and the pricing page for the
 * numbers. These tests fail when those drift apart, so a rename or a new plan
 * cannot quietly leave one of them behind.
 */
const byName = new Map<string, (typeof planSeedRecords)[number]>(
  planSeedRecords.map((p) => [p.planName, p]),
);
const menuCodes = new Set<string>(menuCatalogSeed.map((m) => m.code));
const permissionCodes = new Set<string>(
  permissionCatalogSeed.map((p) => p.code),
);

describe('plan catalog', () => {
  it('has unique names and slugs, and a matrix entry for every plan', () => {
    const names = planSeedRecords.map((p) => p.planName);
    const slugs = planSeedRecords.map((p) => p.slug);
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const name of names) {
      expect(planMenuMatrix[name]).toBeDefined();
      expect(planPermissionMatrix[name]).toBeDefined();
    }
  });

  it('only grants menu and permission codes that exist in the catalog', () => {
    for (const [plan, codes] of Object.entries(planMenuMatrix)) {
      for (const code of codes) {
        expect({ plan, code, known: menuCodes.has(code) }).toEqual({
          plan,
          code,
          known: true,
        });
      }
    }
    for (const [plan, codes] of Object.entries(planPermissionMatrix)) {
      for (const code of codes) {
        expect({ plan, code, known: permissionCodes.has(code) }).toEqual({
          plan,
          code,
          known: true,
        });
      }
    }
  });

  it('keeps every code the application checks in the catalog', () => {
    for (const code of Object.values(PERMISSION_CODES)) {
      expect({ code, known: permissionCodes.has(code) }).toEqual({
        code,
        known: true,
      });
    }
    for (const code of Object.values(MENU_CODES)) {
      if (code.startsWith('LANDLORD_')) {
        expect({ code, known: menuCodes.has(code) }).toEqual({
          code,
          known: true,
        });
      }
    }
  });

  it('gives every higher tier everything the tier below has', () => {
    const tiers = ['Free', 'Basic', 'Pro', 'Business', 'Enterprise'];
    for (let i = 1; i < tiers.length; i += 1) {
      const lower = tiers[i - 1];
      const higher = tiers[i];
      for (const code of planPermissionMatrix[lower]) {
        expect(planPermissionMatrix[higher]).toContain(code);
      }
      for (const code of planMenuMatrix[lower]) {
        expect(planMenuMatrix[higher]).toContain(code);
      }
    }
  });

  it('gives Enterprise every menu and permission', () => {
    expect(new Set(planMenuMatrix.Enterprise)).toEqual(menuCodes);
    expect(new Set(planPermissionMatrix.Enterprise)).toEqual(permissionCodes);
  });

  describe.each(['Basic', 'Pro', 'Business'])('%s annual twin', (tier) => {
    const monthly = byName.get(tier)!;
    const annual = byName.get(`${tier} Annual`)!;

    it('exists and bills yearly', () => {
      expect(annual).toBeDefined();
      expect(monthly.billingInterval).toBe('MONTHLY');
      expect(annual.billingInterval).toBe('ANNUAL');
    });

    it('has the same limits and access as the monthly plan', () => {
      expect({
        propertyLimit: annual.propertyLimit,
        unitLimit: annual.unitLimit,
        unitLimitPerProperty: annual.unitLimitPerProperty,
        tenantLimit: annual.tenantLimit,
        memberLimit: annual.memberLimit,
        trialDays: annual.trialDays,
      }).toEqual({
        propertyLimit: monthly.propertyLimit,
        unitLimit: monthly.unitLimit,
        unitLimitPerProperty: monthly.unitLimitPerProperty,
        tenantLimit: monthly.tenantLimit,
        memberLimit: monthly.memberLimit,
        trialDays: monthly.trialDays,
      });
      expect(planMenuMatrix[`${tier} Annual`]).toEqual(planMenuMatrix[tier]);
      expect(planPermissionMatrix[`${tier} Annual`]).toEqual(
        planPermissionMatrix[tier],
      );
    });

    it('costs ten months and shows twelve months as the crossed-out price', () => {
      expect(annual.priceAmount).toBe(monthly.priceAmount * 10);
      expect((annual as { compareAtAmount?: number }).compareAtAmount).toBe(
        monthly.priceAmount * 12,
      );
    });
  });

  it('keeps Enterprise off the pricing page', () => {
    expect(byName.get('Enterprise')!.isPublic).toBe(false);
  });
});
