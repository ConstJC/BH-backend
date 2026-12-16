import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  HttpExceptionFilter,
  AllExceptionsFilter,
} from '../src/common/filters/http-exception.filter';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor';
import {
  createOrgGraph,
  destroyOrgGraph,
  FIXTURE_PASSWORD,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

/**
 * Every read endpoint, exercised with a real token.
 *
 * This is the test that was missing. `app.e2e-spec.ts` probes routes
 * unauthenticated and asserts 401 — which proves a route is registered and
 * guarded, but never reaches the handler. Five `/admin/*` endpoints returned
 * 500 to a logged-in admin (the controller had no resolvable organization
 * scope) and two `/admin/settings/*` routes returned 501, and nothing in the
 * suite noticed, because no test had ever called them with a token.
 *
 * A 4xx here is fine — the point is that no endpoint blows up.
 */
describe('authenticated endpoint sweep', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let org: OrgGraph;
  const tokens: Record<'owner' | 'admin' | 'tenant', string> = {
    owner: '',
    admin: '',
    tenant: '',
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    // Mirror main.ts, so the sweep sees the same pipeline production does.
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalInterceptors(new ResponseInterceptor());
    app.useGlobalFilters(new HttpExceptionFilter(), new AllExceptionsFilter());
    await app.init();

    prisma = moduleRef.get(PrismaService, { strict: false });
    await prisma.$connect();
    org = await createOrgGraph(prisma, 'sweep');

    const login = async (email: string) => {
      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email, password: FIXTURE_PASSWORD });
      expect(res.status).toBe(200);
      const body = res.body as {
        data?: { accessToken?: string };
        accessToken?: string;
      };
      const token = body.data?.accessToken ?? body.accessToken;
      expect(typeof token).toBe('string');
      return token as string;
    };

    tokens.owner = await login(org.ownerEmail);
    tokens.admin = await login(org.adminEmail);
    tokens.tenant = await login(org.tenantEmail);
  }, 180_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await app.close();
  }, 60_000);

  const landlordRoutes = (o: OrgGraph): string[] => [
    '/api/property-groups',
    `/api/property-groups/${o.propertyGroupId}/members`,
    `/api/property-groups/${o.propertyGroupId}/subscription`,
    `/api/property-groups/${o.propertyGroupId}/stats/overview`,
    `/api/property-groups/${o.propertyGroupId}/properties`,
    `/api/property-groups/${o.propertyGroupId}/properties/${o.propertyId}`,
    `/api/property-groups/${o.propertyGroupId}/properties/${o.propertyId}/units`,
    `/api/property-groups/${o.propertyGroupId}/units`,
    `/api/property-groups/${o.propertyGroupId}/units/${o.wholeUnitId}`,
    `/api/property-groups/${o.propertyGroupId}/units/${o.slottedUnitId}`,
    `/api/property-groups/${o.propertyGroupId}/units/${o.slottedUnitId}/slots`,
    `/api/property-groups/${o.propertyGroupId}/tenants`,
    `/api/property-groups/${o.propertyGroupId}/tenants/${o.tenantId}`,
    `/api/property-groups/${o.propertyGroupId}/leases`,
    `/api/property-groups/${o.propertyGroupId}/leases?status=ACTIVE`,
    `/api/property-groups/${o.propertyGroupId}/leases?expiringBefore=2030-01-01`,
    `/api/property-groups/${o.propertyGroupId}/leases/${o.leaseId}`,
    `/api/property-groups/${o.propertyGroupId}/leases/${o.leaseId}/deposit`,
    `/api/property-groups/${o.propertyGroupId}/invoices`,
    `/api/property-groups/${o.propertyGroupId}/invoices?status=PARTIAL&limit=5`,
    `/api/property-groups/${o.propertyGroupId}/invoices?overdueOnly=true`,
    `/api/property-groups/${o.propertyGroupId}/invoices/${o.invoiceId}`,
    `/api/property-groups/${o.propertyGroupId}/payments`,
    `/api/property-groups/${o.propertyGroupId}/payments?method=CASH&limit=5`,
    `/api/property-groups/${o.propertyGroupId}/payments/${o.paymentId}`,
    `/api/property-groups/${o.propertyGroupId}/deposits/pending`,
    `/api/property-groups/${o.propertyGroupId}/properties/${o.propertyId}/meters`,
    `/api/property-groups/${o.propertyGroupId}/meters/${o.meterId}/readings`,
    `/api/property-groups/${o.propertyGroupId}/readings/worklist?propertyId=${o.propertyId}`,
    `/api/property-groups/${o.propertyGroupId}/properties/${o.propertyId}/utility-accounts`,
    `/api/property-groups/${o.propertyGroupId}/utility-accounts/${o.utilityAccountId}/members`,
    `/api/property-groups/${o.propertyGroupId}/utility-accounts/${o.utilityAccountId}/runs`,
    `/api/property-groups/${o.propertyGroupId}/allocation-runs/${o.allocationRunId}`,
    `/api/property-groups/${o.propertyGroupId}/leases/${o.leaseId}/occupant-counts`,
    `/api/property-groups/${o.propertyGroupId}/units/${o.wholeUnitId}/addons`,
    '/api/users/me',
  ];

  const adminRoutes: string[] = [
    '/api/admin/users',
    '/api/admin/users?userType=LANDLORD&page=1&limit=10',
    '/api/admin/property-groups',
    '/api/admin/property-groups?page=1&limit=10&sort=createdAt&order=desc',
    '/api/admin/subscriptions',
    '/api/admin/subscriptions?page=1&limit=10',
    '/api/admin/subscription-plans',
    '/api/admin/access/menus',
    '/api/admin/access/permissions',
    '/api/admin/settings/menus',
    '/api/admin/settings/menus?includeArchived=true&scope=SYSTEM_ADMIN&search=dash',
    '/api/admin/settings/roles',
    '/api/admin/settings/roles?includeArchived=true',
    '/api/admin/audit',
    '/api/admin/audit?page=1&limit=10',
  ];

  const tenantRoutes = ['/api/me', '/api/me/invoices', '/api/me/payments'];

  const publicRoutes = ['/api/health', '/api'];

  /**
   * The assertion is "does not blow up", not "returns 200": a 4xx can be the
   * correct answer for a probe. A 5xx never is, and a 501 means a route was
   * registered against an unimplemented handler — which Gate 1 forbids.
   */
  const expectNoServerError = async (path: string, token?: string) => {
    const req = request(app.getHttpServer()).get(path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    const res = await req;
    if (res.status >= 500) {
      throw new Error(
        `GET ${path} returned ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    expect(res.status).toBeLessThan(500);
    return res;
  };

  it('serves every landlord read endpoint without a server error', async () => {
    for (const path of landlordRoutes(org)) {
      await expectNoServerError(path, tokens.owner);
    }
  });

  it('serves every platform-admin read endpoint without a server error', async () => {
    // These were the five 500s: /admin/* had no resolvable organization scope.
    for (const path of adminRoutes) {
      await expectNoServerError(path, tokens.admin);
    }
  });

  it('serves every tenant portal endpoint without a server error', async () => {
    for (const path of tenantRoutes) {
      await expectNoServerError(path, tokens.tenant);
    }
  });

  it('serves the public endpoints', async () => {
    for (const path of publicRoutes) {
      await expectNoServerError(path);
    }
  });

  it('answers 200 on the endpoints a dashboard actually loads', async () => {
    // A 4xx is tolerated by the sweep above; these are the ones a screen
    // cannot render without, so they have to genuinely succeed.
    const mustSucceed: [string, keyof typeof tokens][] = [
      ['/api/property-groups', 'owner'],
      [`/api/property-groups/${org.propertyGroupId}/stats/overview`, 'owner'],
      [`/api/property-groups/${org.propertyGroupId}/leases`, 'owner'],
      [`/api/property-groups/${org.propertyGroupId}/invoices`, 'owner'],
      [`/api/property-groups/${org.propertyGroupId}/payments`, 'owner'],
      [`/api/property-groups/${org.propertyGroupId}/tenants`, 'owner'],
      [`/api/property-groups/${org.propertyGroupId}/units`, 'owner'],
      ['/api/admin/users', 'admin'],
      ['/api/admin/property-groups', 'admin'],
      ['/api/admin/subscriptions', 'admin'],
      ['/api/admin/audit', 'admin'],
      ['/api/admin/settings/menus', 'admin'],
      ['/api/admin/settings/roles', 'admin'],
      ['/api/me', 'tenant'],
      ['/api/me/invoices', 'tenant'],
    ];

    for (const [path, who] of mustSucceed) {
      const res = await expectNoServerError(path, tokens[who]);
      if (res.status !== 200) {
        throw new Error(`GET ${path} as ${who} returned ${res.status}`);
      }
    }
  });

  it('never answers 501, which would mean a registered stub', async () => {
    const everything = [
      ...landlordRoutes(org).map((p) => [p, tokens.owner] as const),
      ...adminRoutes.map((p) => [p, tokens.admin] as const),
      ...tenantRoutes.map((p) => [p, tokens.tenant] as const),
    ];
    for (const [path, token] of everything) {
      const res = await request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).not.toBe(501);
    }
  });

  it('keeps internalNotes out of every portal response', async () => {
    for (const path of tenantRoutes) {
      const res = await request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${tokens.tenant}`);
      expect(JSON.stringify(res.body)).not.toContain('internalNotes');
      expect(JSON.stringify(res.body)).not.toContain('Never serialize this');
    }
  });

  it('serializes money as numbers, not Decimal internals', async () => {
    // JSON.stringify on a Prisma Decimal emits {"s":1,"e":3,"d":[3500]}.
    const res = await request(app.getHttpServer())
      .get(
        `/api/property-groups/${org.propertyGroupId}/invoices/${org.invoiceId}`,
      )
      .set('Authorization', `Bearer ${tokens.owner}`)
      .expect(200);
    const { data } = res.body as {
      data: { total: unknown; balance: unknown; lines: { amount: unknown }[] };
    };
    expect(typeof data.total).toBe('number');
    expect(typeof data.balance).toBe('number');
    expect(data.lines.every((l) => typeof l.amount === 'number')).toBe(true);
  });
});
