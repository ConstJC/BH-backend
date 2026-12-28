import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../src/prisma/prisma.service';
import { runAsSystem } from '../../src/common/scope/org-scope.context';
import { ALL_MENU_CODES } from '../../src/access-control/constants/menu-codes';
import { ALL_PERMISSION_CODES } from '../../src/access-control/constants/permission-codes';

/**
 * A real bcrypt hash, so a fixture user can actually log in. The authenticated
 * sweep needs a live token: probing routes unauthenticated only ever reaches
 * the guard, which is how five 500s in /admin/* went unnoticed.
 */
export const FIXTURE_PASSWORD = 'FixturePassw0rd!';

/**
 * Builds one organization's full domain graph — a row in every scoped table.
 *
 * The cross-org suite needs a row per scoped model in *two* organizations to
 * probe them against each other, and later phases need a realistic lease to
 * bill. Everything is created under `runAsSystem` because the fixture is
 * deliberately setting up several organizations at once.
 */
export type OrgGraph = {
  slug: string;
  userId: string;
  /** The owner's login, for tests that need a real token. */
  ownerEmail: string;
  adminUserId: string;
  adminEmail: string;
  tenantUserId: string;
  tenantEmail: string;
  propertyGroupId: string;
  planId: string;
  subscriptionId: string;
  subscriptionInvoiceId: string;
  memberId: string;
  propertyId: string;
  wholeUnitId: string;
  slottedUnitId: string;
  slotAId: string;
  slotBId: string;
  tenantId: string;
  leaseId: string;
  slottedLeaseId: string;
  rentScheduleId: string;
  leaseDocumentId: string;
  invoiceId: string;
  invoiceLineId: string;
  paymentId: string;
  allocationId: string;
  transactionId: string;
  depositEntryId: string;
  inspectionId: string;
  orgAddonCatalogId: string;
  unitAddonId: string;
  meterId: string;
  utilityAccountId: string;
  accountMemberId: string;
  allocationRunId: string;
  allocationShareId: string;
  occupantCountId: string;
  readingId: string;
  inquiryId: string;
  notificationId: string;
  auditId: bigint;
};

/**
 * Model name → the ids this fixture created in that model, so a test can
 * iterate "every scoped model" without restating the list.
 */
export function scopedRowsOf(graph: OrgGraph): Record<string, string[]> {
  return {
    propertyGroupMember: [graph.memberId],
    subscription: [graph.subscriptionId],
    subscriptionInvoice: [graph.subscriptionInvoiceId],
    property: [graph.propertyId],
    unit: [graph.wholeUnitId, graph.slottedUnitId],
    unitSlot: [graph.slotAId, graph.slotBId],
    tenant: [graph.tenantId],
    lease: [graph.leaseId, graph.slottedLeaseId],
    leaseRentSchedule: [graph.rentScheduleId],
    leaseDocument: [graph.leaseDocumentId],
    invoice: [graph.invoiceId],
    invoiceLine: [graph.invoiceLineId],
    payment: [graph.paymentId],
    paymentAllocation: [graph.allocationId],
    paymentTransaction: [graph.transactionId],
    depositLedger: [graph.depositEntryId],
    moveOutInspection: [graph.inspectionId],
    unitAddon: [graph.unitAddonId],
    utilityReading: [graph.readingId],
    meter: [graph.meterId],
    utilityAccount: [graph.utilityAccountId],
    utilityAccountMember: [graph.accountMemberId],
    allocationRun: [graph.allocationRunId],
    allocationShare: [graph.allocationShareId],
    leaseOccupantCount: [graph.occupantCountId],
    inquiry: [graph.inquiryId],
  };
}

/** The two read-only views, checked separately: they have no create path. */
export function viewRowsOf(graph: OrgGraph): Record<string, string[]> {
  return {
    invoiceBalanceView: [graph.invoiceId],
    utilityReadingView: [graph.readingId],
  };
}

/**
 * The fixture plan carries every menu and permission, so a route's own rules are
 * what an e2e test exercises, not the plan. (Plan entitlements are on by
 * default, and the paid-feature routes are checked whatever the flag says.)
 */
const ALL_FIXTURE_MENUS = ALL_MENU_CODES;
const ALL_FIXTURE_PERMISSIONS = ALL_PERMISSION_CODES;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * Suffixes every globally unique value, so a run that dies before teardown
 * does not poison the next one. Several columns here are unique across the
 * whole platform by design — user email, transactionRef, subscription invoice
 * number — and a fixed fixture would collide with its own leftovers.
 */
const runId = () => Math.random().toString(36).slice(2, 8);

export async function createOrgGraph(
  prisma: PrismaService,
  name: string,
): Promise<OrgGraph> {
  const slug = `${name}-${runId()}`;
  return runAsSystem(`test fixture: building org graph "${slug}"`, async () => {
    const passwordHash = await bcrypt.hash(FIXTURE_PASSWORD, 10);

    const user = await prisma.user.create({
      data: {
        email: `owner-${slug}@example.test`,
        password: passwordHash,
        firstName: 'Owner',
        lastName: slug.toUpperCase(),
        userType: 'LANDLORD',
        isEmailVerified: true,
      },
    });

    // A platform admin and a portal tenant, so a sweep can exercise every
    // audience's routes with a real token rather than only the landlord's.
    const adminUser = await prisma.user.create({
      data: {
        email: `admin-${slug}@example.test`,
        password: passwordHash,
        firstName: 'Platform',
        lastName: 'Admin',
        role: 'ADMIN',
        userType: 'SYSTEM_ADMIN',
        isEmailVerified: true,
      },
    });

    // A platform admin needs a team role to use any admin route.
    const superAdminRole = await prisma.accessRole.upsert({
      where: { code: 'SUPER_ADMIN' },
      update: {},
      create: {
        code: 'SUPER_ADMIN',
        name: 'Super Admin',
        isSystem: true,
        scope: 'SYSTEM_ADMIN',
      },
    });
    await prisma.userAccessRole.create({
      data: { userId: adminUser.id, roleId: superAdminRole.id },
    });

    const tenantUser = await prisma.user.create({
      data: {
        email: `portal-${slug}@example.test`,
        password: passwordHash,
        firstName: 'Portal',
        lastName: 'Tenant',
        userType: 'TENANT',
        isEmailVerified: true,
      },
    });

    const ownerRole = await prisma.orgRole.upsert({
      where: { code: 'OWNER' },
      update: {},
      create: { code: 'OWNER', name: 'Owner' },
    });

    const propertyGroup = await prisma.propertyGroup.create({
      data: { groupName: `Org ${slug}`, createdBy: user.id },
    });
    const pgId = propertyGroup.id;

    const member = await prisma.propertyGroupMember.create({
      data: {
        propertyGroupId: pgId,
        userId: user.id,
        roleId: ownerRole.id,
        acceptedAt: new Date(),
      },
    });

    const plan = await prisma.subscriptionPlan.create({
      data: {
        planName: `Plan ${slug}`,
        slug: `plan-${slug}`,
        priceAmount: 499,
        propertyLimit: 10,
        unitLimit: 100,
        tenantLimit: 100,
      },
    });

    for (const code of ALL_FIXTURE_PERMISSIONS) {
      const permission = await prisma.featurePermission.upsert({
        where: { code },
        update: {},
        create: { code, moduleCode: code.split('_')[0], action: 'TEST' },
      });
      await prisma.subscriptionPlanPermission.create({
        data: { subscriptionPlanId: plan.id, permissionId: permission.id },
      });
    }
    for (const code of ALL_FIXTURE_MENUS) {
      const menu = await prisma.featureMenu.upsert({
        where: { code },
        update: {},
        create: { code, label: code, routePattern: `/${code.toLowerCase()}` },
      });
      await prisma.subscriptionPlanMenu.create({
        data: { subscriptionPlanId: plan.id, menuId: menu.id },
      });
    }

    const subscription = await prisma.subscription.create({
      data: {
        propertyGroupId: pgId,
        subscriptionPlanId: plan.id,
        status: 'ACTIVE',
        currentPeriodStart: day('2026-09-01'),
        // Far enough ahead that the grace period never ends under a test run.
        currentPeriodEnd: day('2099-01-01'),
      },
    });

    const subscriptionInvoice = await prisma.subscriptionInvoice.create({
      data: {
        subscriptionId: subscription.id,
        propertyGroupId: pgId,
        invoiceNumber: `SUB-${slug}-0001`,
        periodStart: day('2026-09-01'),
        periodEnd: day('2026-10-01'),
        issuedAt: day('2026-09-01'),
        dueAt: day('2026-09-08'),
        subtotal: 499,
        total: 499,
      },
    });

    const property = await prisma.property.create({
      data: {
        propertyGroupId: pgId,
        propertyType: 'BOARDING_HOUSE',
        propertyName: `Casa ${slug}`,
        addressLine: '1 Test Street',
        city: 'Cebu City',
      },
    });

    const wholeUnit = await prisma.unit.create({
      data: {
        propertyId: property.id,
        propertyGroupId: pgId,
        unitType: 'ENTIRE_UNIT',
        unitName: '101',
        monthlyRent: 12000,
        occupancyMode: 'WHOLE',
        capacity: 1,
      },
    });

    const slottedUnit = await prisma.unit.create({
      data: {
        propertyId: property.id,
        propertyGroupId: pgId,
        unitType: 'DORM',
        unitName: '201',
        monthlyRent: 3500,
        occupancyMode: 'SLOTTED',
        capacity: 2,
      },
    });

    const slotA = await prisma.unitSlot.create({
      data: {
        unitId: slottedUnit.id,
        propertyGroupId: pgId,
        slotLabel: 'Bed 1',
      },
    });
    const slotB = await prisma.unitSlot.create({
      data: {
        unitId: slottedUnit.id,
        propertyGroupId: pgId,
        slotLabel: 'Bed 2',
      },
    });

    const tenant = await prisma.tenant.create({
      data: {
        propertyGroupId: pgId,
        firstName: 'Tina',
        lastName: 'Tenant',
        phone: `0917${slug.padEnd(7, '0').slice(0, 7)}`,
        email: `tenant-${slug}@example.test`,
        internalNotes: 'Never serialize this to a tenant-facing endpoint.',
        userId: tenantUser.id,
      },
    });

    const lease = await prisma.lease.create({
      data: {
        propertyGroupId: pgId,
        propertyId: property.id,
        tenantId: tenant.id,
        unitId: wholeUnit.id,
        leaseNumber: `LSE-${slug}-001`,
        status: 'ACTIVE',
        leaseType: 'MONTHLY',
        startDate: day('2026-09-01'),
        endDate: day('2027-08-31'),
        moveInDate: day('2026-09-01'),
        rentAmount: 12000,
        securityDeposit: 12000,
      },
    });

    const slottedLease = await prisma.lease.create({
      data: {
        propertyGroupId: pgId,
        propertyId: property.id,
        tenantId: tenant.id,
        unitId: slottedUnit.id,
        unitSlotId: slotA.id,
        leaseNumber: `LSE-${slug}-002`,
        status: 'ACTIVE',
        leaseType: 'MONTHLY',
        startDate: day('2026-09-01'),
        endDate: day('2027-08-31'),
        moveInDate: day('2026-09-01'),
        rentAmount: 3500,
        securityDeposit: 3500,
      },
    });

    const rentSchedule = await prisma.leaseRentSchedule.create({
      data: {
        leaseId: lease.id,
        propertyGroupId: pgId,
        rentAmount: 12000,
        effectiveFrom: day('2026-09-01'),
        reason: 'Opening rent',
        changedBy: user.id,
      },
    });

    const leaseDocument = await prisma.leaseDocument.create({
      data: {
        leaseId: lease.id,
        propertyGroupId: pgId,
        documentType: 'LEASE_AGREEMENT',
        fileUrl: `s3://renthub-test/${slug}/agreement.pdf`,
        fileName: 'agreement.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        isTenantVisible: true,
        uploadedBy: user.id,
      },
    });

    const invoice = await prisma.invoice.create({
      data: {
        leaseId: lease.id,
        propertyGroupId: pgId,
        invoiceNumber: `INV-${slug}-0001`,
        periodStart: day('2026-09-01'),
        periodEnd: day('2026-09-30'),
        issuedAt: day('2026-09-01'),
        dueDate: day('2026-09-05'),
        status: 'PARTIAL',
        subtotal: 12000,
        total: 12000,
        amountPaid: 5000,
      },
    });

    const invoiceLine = await prisma.invoiceLine.create({
      data: {
        invoiceId: invoice.id,
        propertyGroupId: pgId,
        lineType: 'RENT',
        description: 'Rent for September 2026',
        quantity: 1,
        unitRate: 12000,
        amount: 12000,
        sourceType: 'lease_rent_schedule',
        sourceId: rentSchedule.id,
      },
    });

    const payment = await prisma.payment.create({
      data: {
        propertyGroupId: pgId,
        leaseId: lease.id,
        amount: 5000,
        method: 'CASH',
        receivedAt: day('2026-09-03'),
        status: 'CONFIRMED',
        reference: `OR-${slug}-1`,
        recordedBy: user.id,
      },
    });

    const allocation = await prisma.paymentAllocation.create({
      data: {
        paymentId: payment.id,
        invoiceId: invoice.id,
        propertyGroupId: pgId,
        amount: 5000,
        allocatedBy: user.id,
      },
    });

    const transaction = await prisma.paymentTransaction.create({
      data: {
        paymentId: payment.id,
        propertyGroupId: pgId,
        transactionRef: `txn-${slug}-0001`,
        gatewayName: 'paymongo',
        amount: 5000,
        status: 'SUCCESS',
      },
    });

    const depositEntry = await prisma.depositLedger.create({
      data: {
        leaseId: lease.id,
        propertyGroupId: pgId,
        entryType: 'COLLECTED',
        amount: 12000,
        reason: 'Security deposit collected at commit',
        createdBy: user.id,
      },
    });

    const inspection = await prisma.moveOutInspection.create({
      data: {
        leaseId: lease.id,
        propertyGroupId: pgId,
        inspectedAt: day('2027-08-31'),
        inspectedBy: user.id,
        items: [
          {
            area: 'Kitchen',
            condition: 'GOOD',
            damageNote: null,
            proposedDeduction: 0,
          },
        ],
        photoUrls: [`s3://renthub-test/${slug}/kitchen.jpg`],
      },
    });

    const orgAddonCatalog = await prisma.unitAddonCatalog.create({
      data: {
        propertyGroupId: pgId,
        name: `Sub-meter ${slug}`,
        category: 'utility',
        billingType: 'METERED',
        unitOfMeasure: 'kWh',
        defaultRate: 11.5,
      },
    });

    const unitAddon = await prisma.unitAddon.create({
      data: {
        unitId: wholeUnit.id,
        addonCatalogId: orgAddonCatalog.id,
        propertyGroupId: pgId,
        rate: 11.5,
        effectiveFrom: day('2026-09-01'),
        meterNumber: `M-${slug}`,
      },
    });

    const meter = await prisma.meter.create({
      data: {
        propertyGroupId: pgId,
        propertyId: property.id,
        unitId: wholeUnit.id,
        addonCatalogId: orgAddonCatalog.id,
        kind: 'SUBMETER',
        label: `M-${slug}`,
        installedAt: day('2026-09-01'),
      },
    });
    const utilityAccount = await prisma.utilityAccount.create({
      data: {
        propertyGroupId: pgId,
        propertyId: property.id,
        addonCatalogId: orgAddonCatalog.id,
        name: `Power ${slug}`,
        tariffRate: 11.5,
        // Left off so a billing run in another test does not finalize it.
        isActive: false,
      },
    });
    const accountMember = await prisma.utilityAccountMember.create({
      data: {
        propertyGroupId: pgId,
        accountId: utilityAccount.id,
        unitId: wholeUnit.id,
        effectiveFrom: day('2026-09-01'),
      },
    });
    const allocationRun = await prisma.allocationRun.create({
      data: {
        propertyGroupId: pgId,
        accountId: utilityAccount.id,
        periodStart: day('2026-09-01'),
        periodEnd: day('2026-09-30'),
        effectiveRate: 11.5,
        tenantBilledAmount: 1633,
        ownerAbsorbedAmount: 0,
        alerts: [],
        policySnapshot: {},
        inputHash: '0'.repeat(64),
      },
    });
    const allocationShare = await prisma.allocationShare.create({
      data: {
        propertyGroupId: pgId,
        runId: allocationRun.id,
        unitId: wholeUnit.id,
        leaseId: lease.id,
        meterId: meter.id,
        component: 'METERED',
        segmentStart: day('2026-09-01'),
        segmentEnd: day('2026-09-30'),
        quantity: 142,
        unitRate: 11.5,
        amount: 1633,
        disposition: 'BILL_TENANT',
        computation: {},
      },
    });
    const occupantCount = await prisma.leaseOccupantCount.create({
      data: {
        propertyGroupId: pgId,
        leaseId: lease.id,
        occupantCount: 2,
        effectiveFrom: day('2026-09-01'),
      },
    });

    const reading = await prisma.utilityReading.create({
      data: {
        meterId: meter.id,
        unitAddonId: unitAddon.id,
        propertyGroupId: pgId,
        readingDate: day('2026-09-30'),
        previousReading: 1000,
        currentReading: 1142,
        ratePerUnit: 11.5,
        readBy: user.id,
      },
    });

    const inquiry = await prisma.inquiry.create({
      data: {
        propertyGroupId: pgId,
        unitId: slottedUnit.id,
        name: 'Ivan Inquirer',
        email: `inquiry-${slug}@example.test`,
        message: 'Is the upper bunk still available?',
        sourcePath: '/explore',
      },
    });

    const notification = await prisma.notification.create({
      data: {
        userId: user.id,
        propertyGroupId: pgId,
        type: 'INVOICE_ISSUED',
        channel: 'EMAIL',
        title: 'Invoice issued',
        body: 'September rent is due.',
      },
    });

    const audit = await prisma.auditTrail.create({
      data: {
        userId: user.id,
        propertyGroupId: pgId,
        action: 'INSERT',
        tableName: 'leases',
        recordId: lease.id,
        ipAddress: '203.0.113.7',
        requestId: `req-${slug}-1`,
        userAgent: 'jest',
      },
    });

    return {
      slug,
      userId: user.id,
      ownerEmail: user.email,
      adminUserId: adminUser.id,
      adminEmail: adminUser.email,
      tenantUserId: tenantUser.id,
      tenantEmail: tenantUser.email,
      propertyGroupId: pgId,
      planId: plan.id,
      subscriptionId: subscription.id,
      subscriptionInvoiceId: subscriptionInvoice.id,
      memberId: member.id,
      propertyId: property.id,
      wholeUnitId: wholeUnit.id,
      slottedUnitId: slottedUnit.id,
      slotAId: slotA.id,
      slotBId: slotB.id,
      tenantId: tenant.id,
      leaseId: lease.id,
      slottedLeaseId: slottedLease.id,
      rentScheduleId: rentSchedule.id,
      leaseDocumentId: leaseDocument.id,
      invoiceId: invoice.id,
      invoiceLineId: invoiceLine.id,
      paymentId: payment.id,
      allocationId: allocation.id,
      transactionId: transaction.id,
      depositEntryId: depositEntry.id,
      inspectionId: inspection.id,
      orgAddonCatalogId: orgAddonCatalog.id,
      unitAddonId: unitAddon.id,
      readingId: reading.id,
      meterId: meter.id,
      utilityAccountId: utilityAccount.id,
      accountMemberId: accountMember.id,
      allocationRunId: allocationRun.id,
      allocationShareId: allocationShare.id,
      occupantCountId: occupantCount.id,
      inquiryId: inquiry.id,
      notificationId: notification.id,
      auditId: audit.id,
    };
  });
}

/** Removes an org graph and its user. Hard deletes, since this is test data. */
export async function destroyOrgGraph(prisma: PrismaService, graph: OrgGraph) {
  await runAsSystem(
    `test fixture: tearing down org graph "${graph.slug}"`,
    async () => {
      // property_groups cascades to every scoped table; audit_trail and
      // notifications null out their org instead, so they go first.
      await prisma.$executeRaw`DELETE FROM audit_trail WHERE "propertyGroupId" = ${graph.propertyGroupId}`;
      await prisma.$executeRaw`DELETE FROM notifications WHERE "propertyGroupId" = ${graph.propertyGroupId}`;
      await prisma.$executeRaw`DELETE FROM property_groups WHERE id = ${graph.propertyGroupId}`;
      // Events name the plan without cascading from it, and would block the
      // delete (an admin assignment in a test writes them).
      await prisma.$executeRaw`DELETE FROM subscription_events WHERE "fromPlanId" = ${graph.planId} OR "toPlanId" = ${graph.planId}`;
      await prisma.$executeRaw`DELETE FROM subscription_plans WHERE id = ${graph.planId}`;
      await prisma.$executeRaw`DELETE FROM users WHERE id IN (${graph.userId}, ${graph.adminUserId}, ${graph.tenantUserId})`;
    },
  );
}
