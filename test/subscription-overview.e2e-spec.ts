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
import { runAsSystem } from '../src/common/scope/org-scope.context';
import {
  createOrgGraph,
  destroyOrgGraph,
  FIXTURE_PASSWORD,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

/** The landlord Subscription page: state banners and the plan request. */
describe('landlord subscription overview', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let org: OrgGraph;
  const tokens = { owner: '', tenant: '' };
  const DAY = 24 * 60 * 60 * 1000;

  type Overview = {
    state: string;
    daysRemaining: number | null;
    current: { planName: string; status: string } | null;
    plans: Array<{ id: string; name: string; features: string[] }>;
  };

  const login = async (email: string) => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password: FIXTURE_PASSWORD });
    const body = res.body as {
      data?: { accessToken?: string };
      accessToken?: string;
    };
    return (body.data?.accessToken ?? body.accessToken) as string;
  };

  const unwrap = <T>(res: request.Response): T =>
    ((res.body as { data?: T }).data ?? res.body) as T;

  const overview = async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/property-groups/${org.propertyGroupId}/subscription/overview`)
      .set('Authorization', `Bearer ${tokens.owner}`);
    expect(res.status).toBe(200);
    return unwrap<Overview>(res);
  };

  const asSystem = <T>(fn: () => Promise<T>) =>
    runAsSystem('subscription overview e2e', fn);

  const setSubscription = (data: Record<string, unknown>) =>
    asSystem(() =>
      prisma.subscription.updateMany({
        where: { propertyGroupId: org.propertyGroupId },
        data,
      }),
    );

  const requestPlan = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(`/api/property-groups/${org.propertyGroupId}/subscription/request`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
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
    await prisma.$connect();
    org = await createOrgGraph(prisma, 'suboverview');
    tokens.owner = await login(org.ownerEmail);
    tokens.tenant = await login(org.tenantEmail);
  }, 180_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await app.close();
  }, 60_000);

  it('reports EXPIRED when the period has already ended', async () => {
    // The fixture's period runs far ahead (so the grace period never ends under
    // a test); end it here, leaving the status ACTIVE.
    await setSubscription({
      currentPeriodEnd: new Date(Date.now() - 10 * DAY),
    });
    const result = await overview();
    expect(result.state).toBe('EXPIRED');
    expect(result.current?.planName).toContain('Plan');
    expect(result.plans.some((p) => p.id === org.planId)).toBe(true);
  });

  it('reports EXPIRING_SOON within 3 days', async () => {
    await setSubscription({
      status: 'ACTIVE',
      currentPeriodEnd: new Date(Date.now() + 2 * DAY),
    });
    const result = await overview();
    expect(result.state).toBe('EXPIRING_SOON');
    expect(result.daysRemaining).toBeLessThanOrEqual(3);
  });

  it('reports ACTIVE with more than 3 days left', async () => {
    await setSubscription({
      currentPeriodEnd: new Date(Date.now() + 30 * DAY),
    });
    expect((await overview()).state).toBe('ACTIVE');
  });

  it('reports PAST_DUE for a payment problem', async () => {
    await setSubscription({ status: 'PAST_DUE' });
    expect((await overview()).state).toBe('PAST_DUE');
  });

  it('reports EXPIRED for a cancelled subscription', async () => {
    await setSubscription({ status: 'CANCELED' });
    expect((await overview()).state).toBe('EXPIRED');
  });

  it('reports NONE when the group has no subscription', async () => {
    await setSubscription({ deletedAt: new Date() });
    const result = await overview();
    expect(result.state).toBe('NONE');
    expect(result.current).toBeNull();
    expect(result.plans.length).toBeGreaterThan(0);
  });

  it('lets an owner request a plan, once an hour', async () => {
    const first = await requestPlan(tokens.owner, {
      subscriptionPlanId: org.planId,
      message: 'Please upgrade us',
    });
    expect(first.status).toBe(201);
    expect(unwrap<{ requested: boolean }>(first).requested).toBe(true);

    const second = await requestPlan(tokens.owner, {
      subscriptionPlanId: org.planId,
    });
    expect(second.status).toBe(400);
  });

  it('rejects an unknown plan and a tenant', async () => {
    expect(
      (await requestPlan(tokens.owner, { subscriptionPlanId: 'nope' })).status,
    ).toBe(404);
    expect([401, 403]).toContain(
      (await requestPlan(tokens.tenant, { subscriptionPlanId: org.planId }))
        .status,
    );
  });
});
