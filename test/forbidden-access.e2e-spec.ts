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

/**
 * Two ways an account ended up on a "forbidden" screen:
 *  - a trial subscription was not counted as a working subscription, and
 *  - an admin could create a user whose role did not match their user type.
 */
describe('forbidden-page causes', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let org: OrgGraph;
  const tokens = { owner: '', admin: '' };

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

  const setStatus = (status: 'TRIALING' | 'ACTIVE' | 'CANCELED') =>
    runAsSystem('forbidden e2e', () =>
      prisma.subscription.updateMany({
        where: { propertyGroupId: org.propertyGroupId },
        data: { status },
      }),
    );

  const subscriptionStatus = async () =>
    (
      await request(app.getHttpServer())
        .get(`/api/property-groups/${org.propertyGroupId}/subscription`)
        .set('Authorization', `Bearer ${tokens.owner}`)
    ).status;

  const createUser = (body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: `forbidden-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.test`,
        sendInvite: false,
        password: 'Sup3rSecret!',
        ...body,
      });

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
    org = await createOrgGraph(prisma, 'forbidden');
    tokens.owner = await login(org.ownerEmail);
    tokens.admin = await login(org.adminEmail);
  }, 180_000);

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM users WHERE email LIKE 'forbidden-%'`;
    if (org) await destroyOrgGraph(prisma, org);
    await app.close();
  }, 60_000);

  it('counts an active subscription', async () => {
    await setStatus('ACTIVE');
    expect(await subscriptionStatus()).toBe(200);
  });

  it('counts a trial as a working subscription', async () => {
    await setStatus('TRIALING');
    expect(await subscriptionStatus()).toBe(200);
  });

  it('keeps a cancelled subscription on its plan until the paid period ends', async () => {
    await setStatus('CANCELED');
    const res = await request(app.getHttpServer())
      .get(`/api/property-groups/${org.propertyGroupId}/subscription`)
      .set('Authorization', `Bearer ${tokens.owner}`);
    expect(res.status).toBe(200);
    expect((res.body as { data: { state: string } }).data.state).toBe(
      'CANCELED_PAID_THROUGH',
    );
  });

  it('rejects a system admin without the ADMIN role', async () => {
    const res = await createUser({ userType: 'SYSTEM_ADMIN', role: 'USER' });
    expect(res.status).toBe(400);
  });

  it('rejects a landlord with the ADMIN role', async () => {
    const res = await createUser({
      userType: 'LANDLORD',
      role: 'ADMIN',
      propertyGroup: { groupName: 'Mismatch Group' },
    });
    expect(res.status).toBe(400);
  });

  it('accepts a matching pair, and fills in the role when it is left out', async () => {
    const superAdmin = await prisma.accessRole.findUniqueOrThrow({
      where: { code: 'SUPER_ADMIN' },
    });
    const res = await createUser({
      userType: 'SYSTEM_ADMIN',
      accessRoleIds: [superAdmin.id],
    });
    expect(res.status).toBe(201);
    const created = ((res.body as { data?: { role: string } }).data ??
      res.body) as { role: string };
    expect(created.role).toBe('ADMIN');
  });
});
