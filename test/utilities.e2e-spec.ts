import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  HttpExceptionFilter,
  AllExceptionsFilter,
} from '../src/common/filters/http-exception.filter';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor';
import { BillingRunService } from '../src/billing/billing-run.service';
import { InvoicesService } from '../src/billing/invoices.service';
import { MetersService } from '../src/utilities/meters.service';
import { AccountsService } from '../src/utilities/accounts.service';
import { RunsService } from '../src/utilities/runs.service';
import { AssignmentsService } from '../src/utilities/assignments.service';
import {
  runAsSystem,
  runInOrgScope,
} from '../src/common/scope/org-scope.context';
import {
  createOrgGraph,
  destroyOrgGraph,
  FIXTURE_PASSWORD,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

/** The smallest bytes that pass the PNG signature check. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * From a meter reading to a line on an invoice, against a real database.
 * The tests run in order and build on one another, as a billing cycle does.
 */
describe('utility metering (services + database)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let meters: MetersService;
  let accounts: AccountsService;
  let runs: RunsService;
  let assignments: AssignmentsService;
  let billingRun: BillingRunService;
  let invoices: InvoicesService;
  let org: OrgGraph;
  let storageDir: string;

  let waterId: string;
  let wholeMeter: string;
  let dormMeter: string;
  let accountId: string;

  const inOrg = <T>(fn: () => Promise<T>) =>
    runInOrgScope(org.propertyGroupId, fn);
  const owner = () => ({ userId: org.userId, orgRole: 'OWNER' });
  const staff = () => ({ userId: org.userId, orgRole: 'STAFF' });
  const read = (meterId: string, readingDate: string, currentReading: string) =>
    inOrg(() =>
      meters.addReading(org.propertyGroupId, owner(), meterId, {
        readingDate,
        currentReading,
      }),
    );
  const bill = (asOf: string) =>
    inOrg(() => billingRun.runForOrg(org.propertyGroupId, { asOf: day(asOf) }));
  const linesFor = (leaseId: string, sourceType: string) =>
    inOrg(() =>
      prisma.invoiceLine.findMany({
        where: {
          sourceType,
          deletedAt: null,
          invoice: { leaseId, status: { not: 'VOID' } },
        },
        include: { invoice: true },
      }),
    );

  beforeAll(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'renthub-storage-'));
    process.env.STORAGE_LOCAL_DIR = storageDir;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new HttpExceptionFilter(), new AllExceptionsFilter());
    await app.init();

    prisma = moduleRef.get(PrismaService, { strict: false });
    meters = moduleRef.get(MetersService, { strict: false });
    accounts = moduleRef.get(AccountsService, { strict: false });
    runs = moduleRef.get(RunsService, { strict: false });
    assignments = moduleRef.get(AssignmentsService, { strict: false });
    billingRun = moduleRef.get(BillingRunService, { strict: false });
    invoices = moduleRef.get(InvoicesService, { strict: false });

    await prisma.$connect();
    org = await createOrgGraph(prisma, 'utilities');
    // A second utility, so the fixture's own power meter stays out of the way.
    waterId = await runAsSystem('test: water catalog', async () => {
      const catalog = await prisma.unitAddonCatalog.create({
        data: {
          propertyGroupId: org.propertyGroupId,
          name: 'Water',
          category: 'utility',
          billingType: 'METERED',
          unitOfMeasure: 'cu.m',
        },
      });
      return catalog.id;
    });
  }, 180_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await app.close();
    await rm(storageDir, { recursive: true, force: true });
  }, 60_000);

  it('sets up a submeter per room and a fixed-rate account', async () => {
    const meter = (unitId: string, label: string) =>
      inOrg(() =>
        meters.create(org.propertyGroupId, owner(), org.propertyId, {
          addonCatalogId: waterId,
          kind: 'SUBMETER',
          unitId,
          label,
          installedAt: '2026-10-31',
          initialReading: '100',
        }),
      );
    wholeMeter = (await meter(org.wholeUnitId, '101 water')).id;
    dormMeter = (await meter(org.slottedUnitId, '201 water')).id;
    await expect(meter(org.wholeUnitId, 'again')).rejects.toMatchObject({
      response: { code: 'SUBMETER_EXISTS' },
    });

    const account = await inOrg(() =>
      accounts.create(org.propertyGroupId, owner(), org.propertyId, {
        addonCatalogId: waterId,
        name: 'Water',
        tariffRate: '50',
        autoFinalize: true,
      }),
    );
    accountId = account.id;
    const members = await inOrg(() =>
      accounts.setMembers(org.propertyGroupId, owner(), accountId, {
        effectiveFrom: '2026-11-01',
        members: [
          { unitId: org.wholeUnitId, role: 'METERED' },
          { unitId: org.slottedUnitId, role: 'METERED' },
        ],
      }),
    );
    expect(members).toHaveLength(2);
  });

  it('refuses readings that break the chain, and STAFF without a photo', async () => {
    await expect(read(wholeMeter, '2026-11-30', '99')).rejects.toThrow();
    await expect(read(wholeMeter, '2026-10-31', '110')).rejects.toThrow();
    await expect(read(wholeMeter, '2027-12-31', '110')).rejects.toThrow();
    await expect(
      inOrg(() =>
        meters.addReading(org.propertyGroupId, staff(), wholeMeter, {
          readingDate: '2026-11-30',
          currentReading: '110',
        }),
      ),
    ).rejects.toThrow(/photo/i);
  });

  it('bills the usage once, on the period in which it was read', async () => {
    await read(wholeMeter, '2026-11-30', '110');
    await read(dormMeter, '2026-11-30', '120');

    const report = await bill('2026-12-16');
    expect(report.skipped.filter((s) => s.startsWith('utility'))).toEqual([]);
    expect(report.utilityRunsFinalized).toBe(1);

    for (const [leaseId, amount] of [
      [org.leaseId, '500'],
      [org.slottedLeaseId, '1000'],
    ]) {
      const lines = await linesFor(leaseId, 'allocation_share');
      expect(lines).toHaveLength(1);
      expect(lines[0].amount.toString()).toBe(amount);
      expect(lines[0].lineType).toBe('ADDON_METERED');
      expect(lines[0].invoice.periodStart).toEqual(day('2026-11-01'));
      expect(lines[0].invoice.status).not.toBe('DRAFT');
      const bound = await inOrg(() =>
        prisma.allocationShare.findFirst({
          where: { id: lines[0].sourceId! },
        }),
      );
      expect(bound?.invoiceLineId).toBe(lines[0].id);
    }

    await bill('2026-12-16');
    expect(await linesFor(org.leaseId, 'allocation_share')).toHaveLength(1);
  });

  it('protects billed readings and runs', async () => {
    const [latest] = await inOrg(() => meters.readings(wholeMeter));
    await expect(
      inOrg(() => meters.voidReading(latest.id, owner(), 'typo')),
    ).rejects.toMatchObject({ response: { code: 'READING_BILLED' } });
    const [run] = await inOrg(() => runs.list(accountId));
    await expect(
      inOrg(() => runs.void(run.id, org.userId)),
    ).rejects.toMatchObject({ response: { code: 'RUN_BILLED' } });
  });

  it('moves the charge to the next invoice when one is voided', async () => {
    const [line] = await linesFor(org.leaseId, 'allocation_share');
    await inOrg(() =>
      invoices.void(line.invoiceId, org.userId, { reason: 'wrong' } as never),
    );
    const freed = await inOrg(() =>
      prisma.allocationShare.findFirst({ where: { id: line.sourceId! } }),
    );
    expect(freed?.invoiceLineId).toBeNull();

    await inOrg(() =>
      assignments.addUnitAddon(org.propertyGroupId, owner(), org.wholeUnitId, {
        addonCatalogId: wifiId,
        rate: '500',
        effectiveFrom: '2026-12-01',
      }),
    );
    await bill('2027-01-01');

    const lines = await linesFor(org.leaseId, 'allocation_share');
    expect(lines).toHaveLength(1);
    expect(lines[0].invoice.periodStart).toEqual(day('2027-01-01'));
    const wifi = await linesFor(org.leaseId, 'unit_addon');
    expect(wifi.map((l) => l.amount.toString())).toEqual(['500']);
  });

  let wifiId: string;
  beforeAll(async () => {
    wifiId = await runAsSystem('test: wifi catalog', async () => {
      const catalog = await prisma.unitAddonCatalog.create({
        data: {
          propertyGroupId: org.propertyGroupId,
          name: 'WiFi',
          category: 'internet',
          billingType: 'FLAT_FEE',
        },
      });
      return catalog.id;
    });
  });

  it('holds a manual account for review and rejects a stale draft', async () => {
    const account = await inOrg(() =>
      prisma.utilityAccount.findFirstOrThrow({ where: { id: accountId } }),
    );
    await inOrg(() =>
      accounts.update(accountId, owner(), {
        version: account.version,
        autoFinalize: false,
      }),
    );
    await read(wholeMeter, '2026-12-15', '114');

    const draft = await inOrg(() =>
      runs.compute(org.propertyGroupId, accountId),
    );
    expect(draft?.status).toBe('DRAFT');
    expect(draft?.tenantBilledAmount.toString()).toBe('200');

    const current = await inOrg(() =>
      prisma.utilityAccount.findFirstOrThrow({ where: { id: accountId } }),
    );
    await inOrg(() =>
      accounts.update(accountId, owner(), {
        version: current.version,
        tariffRate: '60',
      }),
    );
    await expect(
      inOrg(() => runs.finalize(org.propertyGroupId, draft!.id, org.userId)),
    ).rejects.toMatchObject({ response: { code: 'RUN_STALE' } });

    const fresh = await inOrg(() =>
      runs.compute(org.propertyGroupId, accountId),
    );
    expect(fresh?.id).toBe(draft!.id);
    expect(fresh?.tenantBilledAmount.toString()).toBe('240');
    const done = await inOrg(() =>
      runs.finalize(org.propertyGroupId, fresh!.id, org.userId),
    );
    expect(done.status).toBe('FINALIZED');

    // Unbilled, so it can be undone and the reading computed again.
    await inOrg(() => runs.void(done.id, org.userId));
    const again = await inOrg(() =>
      runs.compute(org.propertyGroupId, accountId),
    );
    expect(again?.id).not.toBe(done.id);
    expect(again?.tenantBilledAmount.toString()).toBe('240');
  });

  it('removes an account with its draft and keeps finalized history', async () => {
    await inOrg(() => accounts.remove(accountId, owner()));

    const left = await inOrg(() => accounts.list(org.propertyId));
    expect(left.map((a) => a.id)).not.toContain(accountId);
    const history = await inOrg(() =>
      prisma.allocationRun.findMany({ where: { accountId } }),
    );
    expect(history.length).toBeGreaterThan(0);
    expect(history.every((run) => run.status !== 'DRAFT')).toBe(true);
  });

  it('stores a photo privately and serves it only by signed link', async () => {
    const http = () => request(app.getHttpServer());
    const login = await http()
      .post('/api/auth/login')
      .send({ email: org.ownerEmail, password: FIXTURE_PASSWORD });
    const body = login.body as {
      data?: { accessToken?: string };
      accessToken?: string;
    };
    const token = body.data?.accessToken ?? body.accessToken;
    const upload = (data: Buffer, name: string) =>
      http()
        .post(`/api/property-groups/${org.propertyGroupId}/utility-photos`)
        .set('Authorization', `Bearer ${token}`)
        .attach('photo', data, name);

    await upload(Buffer.from('<svg/>'), 'fake.png').expect(400);
    const res = await upload(PNG, 'meter.png').expect(201);
    const { data } = res.body as { data: { key: string; url: string } };
    expect(data.key.startsWith(`${org.propertyGroupId}/utility/`)).toBe(true);

    const link = new URL(data.url);
    await http().get(`${link.pathname}${link.search}`).expect(200);
    link.searchParams.set('sig', '0'.repeat(64));
    await http().get(`${link.pathname}${link.search}`).expect(404);

    // Another organization's key cannot be attached to a reading here.
    await expect(
      inOrg(() =>
        meters.addReading(org.propertyGroupId, staff(), dormMeter, {
          readingDate: '2026-12-15',
          currentReading: '130',
          photoKey: data.key.replace(org.propertyGroupId, 'someoneelse'),
        }),
      ),
    ).rejects.toThrow();
    const ok = await inOrg(() =>
      meters.addReading(org.propertyGroupId, staff(), dormMeter, {
        readingDate: '2026-12-15',
        currentReading: '130',
        photoKey: data.key,
      }),
    );
    expect(ok.photoUrl).toContain('/api/files?');
  });
});
