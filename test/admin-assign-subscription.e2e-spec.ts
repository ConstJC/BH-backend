import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { runAsSystem } from '../src/common/scope/org-scope.context';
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

/** POST /admin/subscriptions: change a group's plan, or create its subscription. */
describe('admin assign subscription', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let org: OrgGraph;
  let otherPlanId: string;
  let annualPlanId: string;
  const tokens = { owner: '', admin: '' };

  const login = async (email: string) => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password: FIXTURE_PASSWORD });
    expect(res.status).toBe(200);
    const body = res.body as {
      data?: { accessToken?: string };
      accessToken?: string;
    };
    return (body.data?.accessToken ?? body.accessToken) as string;
  };

  const assign = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/api/admin/subscriptions')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  /** Test assertions read the database directly, outside any request scope. */
  const asSystem = <T>(fn: () => Promise<T>) =>
    runAsSystem('admin assign subscription e2e', fn);

  const unwrap = <T>(res: request.Response): T =>
    ((res.body as { data?: T }).data ?? res.body) as T;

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
    org = await createOrgGraph(prisma, 'assignsub');
    const slug = `assignsub-${Date.now()}`;
    const plan = await prisma.subscriptionPlan.create({
      data: {
        planName: `Plan ${slug}`,
        slug,
        priceAmount: 999,
        propertyLimit: 0,
        unitLimit: 0,
        unitLimitPerProperty: 0,
        tenantLimit: 0,
      },
    });
    otherPlanId = plan.id;
    const annual = await prisma.subscriptionPlan.create({
      data: {
        planName: `Annual ${slug}`,
        slug: `annual-${slug}`,
        priceAmount: 9990,
        billingInterval: 'ANNUAL',
        propertyLimit: 0,
        unitLimit: 0,
        unitLimitPerProperty: 0,
        tenantLimit: 0,
      },
    });
    annualPlanId = annual.id;
    tokens.owner = await login(org.ownerEmail);
    tokens.admin = await login(org.adminEmail);
  }, 180_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    for (const id of [otherPlanId, annualPlanId].filter(Boolean)) {
      await prisma.$executeRaw`DELETE FROM subscription_events WHERE "fromPlanId" = ${id} OR "toPlanId" = ${id}`;
      await prisma.$executeRaw`DELETE FROM subscriptions WHERE "subscriptionPlanId" = ${id}`;
      await prisma.$executeRaw`DELETE FROM subscription_plans WHERE id = ${id}`;
    }
    await app.close();
  }, 60_000);

  it('changes the plan of a group that already has a live subscription', async () => {
    const res = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: otherPlanId,
    });
    expect(res.status).toBe(201);
    expect(unwrap<{ mode: string }>(res).mode).toBe('updated');

    const live = await asSystem(() =>
      prisma.subscription.findMany({
        where: {
          propertyGroupId: org.propertyGroupId,
          status: { notIn: ['CANCELED', 'EXPIRED'] },
          deletedAt: null,
        },
      }),
    );
    expect(live).toHaveLength(1);
    expect(live[0].subscriptionPlanId).toBe(otherPlanId);
    expect(live[0].status).toBe('ACTIVE');

    const events = await asSystem(() =>
      prisma.subscriptionEvent.findMany({
        where: { subscriptionId: live[0].id, eventType: 'PLAN_CHANGED' },
      }),
    );
    expect(events).toHaveLength(1);
    expect(events[0].toPlanId).toBe(otherPlanId);
  });

  it('creates a new subscription when the group has none live', async () => {
    await asSystem(() =>
      prisma.subscription.updateMany({
        where: { propertyGroupId: org.propertyGroupId },
        data: { status: 'CANCELED' },
      }),
    );
    const res = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: org.planId,
    });
    expect(res.status).toBe(201);
    expect(unwrap<{ mode: string }>(res).mode).toBe('created');

    const created = await asSystem(() =>
      prisma.subscription.findFirstOrThrow({
        where: {
          propertyGroupId: org.propertyGroupId,
          status: 'ACTIVE',
          deletedAt: null,
        },
      }),
    );
    expect(created.subscriptionPlanId).toBe(org.planId);
    expect(created.provisioningMode).toBe('ADMIN_ASSIGNED');
    expect(created.currentPeriodEnd.getTime()).toBeGreaterThan(
      Date.now() + 27 * 24 * 3600 * 1000,
    );
  });

  it('runs a new annual plan for a year', async () => {
    await asSystem(() =>
      prisma.subscription.updateMany({
        where: { propertyGroupId: org.propertyGroupId },
        data: { status: 'CANCELED' },
      }),
    );
    const res = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: annualPlanId,
    });
    expect(res.status).toBe(201);
    const sub = await asSystem(() =>
      prisma.subscription.findFirstOrThrow({
        where: { propertyGroupId: org.propertyGroupId, status: 'ACTIVE' },
      }),
    );
    expect(sub.currentPeriodEnd.getTime()).toBeGreaterThan(
      Date.now() + 360 * 24 * 3600 * 1000,
    );
  });

  it('applies a chosen end date to an existing subscription', async () => {
    const res = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: org.planId,
      periodEnd: '2099-01-01',
    });
    expect(res.status).toBe(201);
    const sub = await asSystem(() =>
      prisma.subscription.findFirstOrThrow({
        where: { propertyGroupId: org.propertyGroupId, status: 'ACTIVE' },
      }),
    );
    expect(sub.currentPeriodEnd.getUTCFullYear()).toBe(2099);
  });

  it('rejects bad input', async () => {
    const missingGroup = await assign(tokens.admin, {
      propertyGroupId: 'nope',
      subscriptionPlanId: org.planId,
    });
    expect(missingGroup.status).toBe(404);

    const missingPlan = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: 'nope',
    });
    expect(missingPlan.status).toBe(404);

    const past = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: org.planId,
      periodEnd: '2001-01-01',
    });
    expect(past.status).toBe(400);

    const badStatus = await assign(tokens.admin, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: org.planId,
      status: 'SUSPENDED',
    });
    expect(badStatus.status).toBe(400);
  });

  it('is closed to non-admins', async () => {
    const res = await assign(tokens.owner, {
      propertyGroupId: org.propertyGroupId,
      subscriptionPlanId: org.planId,
    });
    expect([401, 403]).toContain(res.status);
  });
});
