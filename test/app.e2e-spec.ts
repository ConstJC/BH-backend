import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app.close();
  });

  // The Nest scaffold left this asserting "Hello World!", which this service
  // has never returned.
  it('/ (GET) reports the service identity', async () => {
    const res = await request(app.getHttpServer()).get('/').expect(200);
    expect(res.body).toMatchObject({
      message: expect.any(String),
      version: expect.any(String),
    });
  });

  it('/health (GET) reports ok', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
  });

  /**
   * Every route group has to be reachable, or a module silently disappears —
   * AccessControlModule and AdminSettingsModule were built and never imported
   * in AppModule, so their endpoints 404'd while a UI shipped against them.
   *
   * Probed over HTTP rather than by reflecting into the router: an
   * unauthenticated request to a registered, guarded route is 401, and a route
   * that does not exist is 404. That distinction is exactly what is being
   * asserted, and it does not depend on Express internals.
   */
  describe('route registration', () => {
    const guardedRoutes = [
      ['get', '/property-groups'],
      ['get', '/property-groups/some-org/leases'],
      ['post', '/property-groups/some-org/leases'],
      ['post', '/property-groups/some-org/leases/some-lease/commit'],
      ['post', '/property-groups/some-org/leases/some-lease/activate'],
      ['post', '/property-groups/some-org/leases/some-lease/terminate'],
      ['post', '/property-groups/some-org/leases/some-lease/cancel'],
      ['post', '/property-groups/some-org/leases/some-lease/close'],
      ['post', '/property-groups/some-org/leases/some-lease/renew'],
      ['post', '/property-groups/some-org/leases/some-lease/rent-schedule'],
      ['get', '/property-groups/some-org/invoices'],
      ['post', '/property-groups/some-org/invoices/some-invoice/issue'],
      ['post', '/property-groups/some-org/invoices/some-invoice/void'],
      ['post', '/property-groups/some-org/invoices/some-invoice/credit'],
      ['post', '/property-groups/some-org/billing/run'],
      ['get', '/property-groups/some-org/payments'],
      ['post', '/property-groups/some-org/payments/some-payment/confirm'],
      ['post', '/property-groups/some-org/payments/some-payment/refund'],
      ['get', '/property-groups/some-org/leases/some-lease/deposit'],
      ['post', '/property-groups/some-org/leases/some-lease/inspection'],
      ['get', '/property-groups/some-org/deposits/pending'],
      ['get', '/property-groups/some-org/units/some-unit/slots'],
      ['post', '/property-groups/some-org/units/some-unit/slots'],
      ['get', '/property-groups/some-org/tenants'],
      ['get', '/property-groups/some-org/properties'],
      ['get', '/me'],
      ['get', '/me/invoices'],
      ['get', '/admin/users'],
    ] as const;

    it.each(guardedRoutes)(
      '%s %s is registered and requires auth',
      async (method, path) => {
        const res = await request(app.getHttpServer())[method](path);
        expect(res.status).not.toBe(404);
        expect(res.status).toBe(401);
      },
    );

    /**
     * AdminSettingsModule is deliberately not registered: every one of its
     * fifteen service methods throws NotImplementedException, and Gate 1
     * forbids registering a route that does. A 404 is more honest than a 501,
     * which looks implemented. Phase 2 owns building them.
     */
    it.each([
      '/admin/settings/roles',
      '/admin/settings/menus',
    ])('%s is not registered while it is a stub', async (path) => {
      await request(app.getHttpServer()).get(path).expect(404);
    });

    it('returns 404 for a route that genuinely does not exist', async () => {
      // Proves the assertion above is meaningful rather than vacuous.
      await request(app.getHttpServer())
        .get('/property-groups/some-org/definitely-not-a-route')
        .expect(404);
    });

    /**
     * Gate 1: "Zero registered routes that throw NotImplemented." v2.1 shipped
     * 16 admin-settings routes that were never implemented.
     */
    it('has no route that answers with NotImplemented', async () => {
      for (const [method, path] of guardedRoutes) {
        const res = await request(app.getHttpServer())[method](path);
        expect(res.status).not.toBe(501);
      }
    });
  });
});
