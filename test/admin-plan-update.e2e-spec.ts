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
 * Editing a plan's menus and permissions used to delete and re-insert the link
 * rows, which the soft-delete guard rejects with a 500.
 */
describe('admin plan update', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let org: OrgGraph;
  let token = '';

  const patch = (body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .patch(`/api/admin/subscription-plans/${org.planId}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const liveMenus = () =>
    prisma.subscriptionPlanMenu.count({
      where: { subscriptionPlanId: org.planId },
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
    org = await createOrgGraph(prisma, 'planupd');
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: org.adminEmail, password: FIXTURE_PASSWORD });
    const body = res.body as { data?: { accessToken?: string } };
    token = body.data?.accessToken as string;
  }, 180_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await app.close();
  }, 60_000);

  it('drops a menu, then brings it back', async () => {
    const all = await liveMenus();
    const menus = await prisma.subscriptionPlanMenu.findMany({
      where: { subscriptionPlanId: org.planId },
      include: { menu: true },
    });
    const codes = menus.map((m) => m.menu.code);
    expect(all).toBeGreaterThan(1);

    const dropped = await patch({ menuCodes: codes.slice(1) });
    expect(dropped.status).toBe(200);
    expect(await liveMenus()).toBe(all - 1);

    const restored = await patch({ menuCodes: codes });
    expect(restored.status).toBe(200);
    expect(await liveMenus()).toBe(all);
  });

  it('replaces permissions without a server error', async () => {
    const res = await patch({ permissionCodes: [] });
    expect(res.status).toBe(200);
  });
});
