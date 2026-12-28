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

/** Admin links a landlord to a business, both ways round. */
describe('admin landlord and property group linking', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let org: OrgGraph;
  let adminToken: string;
  const userIds: string[] = [];
  const groupIds: string[] = [];
  const PASSWORD = 'Linking-pass-123';

  const login = async (email: string, password = PASSWORD) => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password });
    expect(res.status).toBe(200);
    return (res.body as { data: { accessToken: string } }).data.accessToken;
  };

  const post = (path: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

  const createLandlord = async (extra: Record<string, unknown> = {}) => {
    const email = `link-${Date.now()}-${userIds.length}@example.test`;
    const res = await post('/api/admin/users', {
      firstName: 'Link',
      lastName: 'Landlord',
      email,
      userType: 'LANDLORD',
      sendInvite: false,
      password: PASSWORD,
      ...extra,
    });
    expect(res.status).toBe(201);
    const { id } = (res.body as { data: { id: string } }).data;
    userIds.push(id);
    return { id, email };
  };

  const myGroupIds = async (email: string) => {
    const res = await request(app.getHttpServer())
      .get('/api/property-groups')
      .set('Authorization', `Bearer ${await login(email)}`);
    expect(res.status).toBe(200);
    return JSON.stringify(res.body);
  };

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
    org = await createOrgGraph(prisma, 'ownerlink');
    adminToken = await login(org.adminEmail, FIXTURE_PASSWORD);
  }, 180_000);

  afterAll(async () => {
    for (const id of groupIds) {
      await prisma.$executeRaw`DELETE FROM audit_trail WHERE "propertyGroupId" = ${id} OR "recordId" = ${id}`;
      await prisma.$executeRaw`DELETE FROM property_groups WHERE id = ${id}`;
    }
    if (org) await destroyOrgGraph(prisma, org);
    for (const id of userIds) {
      await prisma.$executeRaw`DELETE FROM audit_trail WHERE "recordId" = ${id} OR "userId" = ${id}`;
      await prisma.$executeRaw`DELETE FROM users WHERE id = ${id}`;
    }
    await app.close();
  }, 60_000);

  it('creates a group for an existing landlord who can then open it', async () => {
    const landlord = await createLandlord();
    const res = await post('/api/admin/property-groups', {
      groupName: `Org link ${Date.now()}`,
      ownerUserId: landlord.id,
    });
    expect(res.status).toBe(201);
    const { id } = (res.body as { data: { id: string } }).data;
    groupIds.push(id);
    expect(await myGroupIds(landlord.email)).toContain(id);
  });

  it('adds a new landlord to an existing group as co-owner', async () => {
    const landlord = await createLandlord({
      propertyGroupId: org.propertyGroupId,
    });
    expect(await myGroupIds(landlord.email)).toContain(org.propertyGroupId);
  });

  it('creates an ownerless group that the first linked landlord owns', async () => {
    const res = await post('/api/admin/property-groups', {
      groupName: `Org ownerless ${Date.now()}`,
    });
    expect(res.status).toBe(201);
    const group = (res.body as { data: { id: string; owner: unknown } }).data;
    groupIds.push(group.id);
    expect(group.owner).toBeNull();

    const landlord = await createLandlord({ propertyGroupId: group.id });
    expect(await myGroupIds(landlord.email)).toContain(group.id);
    const details = await request(app.getHttpServer())
      .get(`/api/admin/property-groups/${group.id}/details`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(details.body).toMatchObject({
      data: { owner: { id: landlord.id } },
    });
  });

  it('refuses a non-landlord as owner', async () => {
    const res = await post('/api/admin/property-groups', {
      groupName: `Org link refused ${Date.now()}`,
      ownerUserId: org.tenantUserId,
    });
    expect(res.status).toBe(400);
  });
});
