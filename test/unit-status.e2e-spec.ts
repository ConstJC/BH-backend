import * as bcrypt from 'bcrypt';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { BadRequestException, ConflictException } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { PropertiesService } from '../src/properties/properties.service';
import {
  HttpExceptionFilter,
  AllExceptionsFilter,
} from '../src/common/filters/http-exception.filter';
import { ResponseInterceptor } from '../src/common/interceptors/response.interceptor';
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

/**
 * Unit-update access control and lease-dependent status rules.
 *
 * PropertiesService.updateUnit already wrote `status` by hand with no org-role
 * gate and only checked ACTIVE leases (missing PENDING_MOVE_IN), and did not
 * stop a caller from hand-setting AVAILABLE/OCCUPIED/RESERVED against a live
 * lease. This suite pins down the hardened contract: ADMIN/OWNER only,
 * MAINTENANCE/NOT_AVAILABLE blocked by an ACTIVE *or* PENDING_MOVE_IN lease,
 * every other status value coming only from `syncUnitStatus`.
 */
describe('unit status editing (access + lease dependency)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let properties: PropertiesService;
  let org: OrgGraph;
  let staffUserId: string;
  const tokens: Record<'owner' | 'staff', string> = { owner: '', staff: '' };

  const inOrg = <T>(fn: () => Promise<T>) =>
    runInOrgScope(org.propertyGroupId, fn);

  const createUnit = async (unitName: string) =>
    runAsSystem('test: fresh unit', async () => {
      const property = await prisma.property.findFirstOrThrow({
        where: { propertyGroupId: org.propertyGroupId },
      });
      return prisma.unit.create({
        data: {
          propertyId: property.id,
          propertyGroupId: org.propertyGroupId,
          unitType: 'ENTIRE_UNIT',
          unitName,
          monthlyRent: 8000,
          occupancyMode: 'WHOLE',
          capacity: 1,
        },
      });
    });

  let leaseSeq = 0;
  const createLeaseOnUnit = async (
    unitId: string,
    status: 'PENDING_MOVE_IN' | 'ACTIVE',
  ) =>
    runAsSystem('test: lease on unit', async () => {
      leaseSeq += 1;
      const property = await prisma.property.findFirstOrThrow({
        where: { propertyGroupId: org.propertyGroupId },
      });
      const tenant = await prisma.tenant.create({
        data: {
          propertyGroupId: org.propertyGroupId,
          firstName: 'Case',
          lastName: `Tenant${leaseSeq}`,
          phone: `0917${String(leaseSeq).padStart(7, '0')}`,
          email: `case-${leaseSeq}-${org.slug}@example.test`,
        },
      });
      return prisma.lease.create({
        data: {
          propertyGroupId: org.propertyGroupId,
          propertyId: property.id,
          tenantId: tenant.id,
          unitId,
          leaseNumber: `LSE-${org.slug}-${leaseSeq}`,
          status,
          leaseType: 'MONTHLY',
          startDate: new Date('2026-11-01T00:00:00.000Z'),
          endDate: new Date('2027-10-31T00:00:00.000Z'),
          moveInDate: new Date('2026-11-15T00:00:00.000Z'),
          rentAmount: 9000,
          securityDeposit: 9000,
        },
      });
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
    properties = moduleRef.get(PropertiesService, { strict: false });
    await prisma.$connect();
    org = await createOrgGraph(prisma, 'unitstatus');

    const staffUser = await runAsSystem(
      'test fixture: adding a STAFF member',
      async () => {
        const staffRole = await prisma.orgRole.upsert({
          where: { code: 'STAFF' },
          update: {},
          create: { code: 'STAFF', name: 'Staff' },
        });
        const created = await prisma.user.create({
          data: {
            email: `staff-${org.slug}@example.test`,
            password: await bcrypt.hash(FIXTURE_PASSWORD, 10),
            firstName: 'Staff',
            lastName: org.slug.toUpperCase(),
            userType: 'LANDLORD',
            isEmailVerified: true,
          },
        });
        await prisma.propertyGroupMember.create({
          data: {
            propertyGroupId: org.propertyGroupId,
            userId: created.id,
            roleId: staffRole.id,
            acceptedAt: new Date(),
          },
        });
        return created;
      },
    );
    staffUserId = staffUser.id;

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
    tokens.staff = await login(staffUser.email);
  }, 120_000);

  afterAll(async () => {
    if (staffUserId) {
      // Raw SQL: the Prisma client refuses a hard delete of a soft-deletable
      // model, and the old `.delete().catch(() => undefined)` swallowed that
      // refusal, so this user was left behind on every run.
      await prisma.$executeRaw`DELETE FROM users WHERE id = ${staffUserId}`;
    }
    if (org) await destroyOrgGraph(prisma, org);
    await app.close();
  }, 60_000);

  describe('org-role gate', () => {
    it('rejects a STAFF member with 403', async () => {
      const res = await request(app.getHttpServer())
        .patch(
          `/api/property-groups/${org.propertyGroupId}/units/${org.wholeUnitId}`,
        )
        .set('Authorization', `Bearer ${tokens.staff}`)
        .send({ unitName: 'Staff should not get here' });
      expect(res.status).toBe(403);
    });

    it('does not reject an OWNER on role grounds', async () => {
      const res = await request(app.getHttpServer())
        .patch(
          `/api/property-groups/${org.propertyGroupId}/units/${org.wholeUnitId}`,
        )
        .set('Authorization', `Bearer ${tokens.owner}`)
        .send({ unitName: '101-Renamed' });
      expect(res.status).toBe(200);
    });
  });

  describe('hand-settable status values', () => {
    it('rejects OCCUPIED as a direct value', async () => {
      await expect(
        inOrg(() =>
          properties.updateUnit(org.wholeUnitId, org.userId, {
            status: 'OCCUPIED',
          } as never),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects RESERVED as a direct value', async () => {
      await expect(
        inOrg(() =>
          properties.updateUnit(org.wholeUnitId, org.userId, {
            status: 'RESERVED',
          } as never),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects PARTIALLY_OCCUPIED as a direct value', async () => {
      await expect(
        inOrg(() =>
          properties.updateUnit(org.wholeUnitId, org.userId, {
            status: 'PARTIALLY_OCCUPIED',
          } as never),
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('lease dependency', () => {
    it('rejects MAINTENANCE while the unit has an ACTIVE lease', async () => {
      // org.wholeUnitId already carries org.leaseId as ACTIVE (fixture).
      await expect(
        inOrg(() =>
          properties.updateUnit(org.wholeUnitId, org.userId, {
            status: 'MAINTENANCE',
          } as never),
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects MAINTENANCE while the unit has a PENDING_MOVE_IN lease (the fixed gap)', async () => {
      const unit = await createUnit('Pending-move-in test unit');
      await createLeaseOnUnit(unit.id, 'PENDING_MOVE_IN');

      await expect(
        inOrg(() =>
          properties.updateUnit(unit.id, org.userId, {
            status: 'NOT_AVAILABLE',
          } as never),
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('allows MAINTENANCE when the unit has no live lease', async () => {
      const unit = await createUnit('Free unit for maintenance test');

      const updated = await inOrg(() =>
        properties.updateUnit(unit.id, org.userId, {
          status: 'MAINTENANCE',
        } as never),
      );
      expect(updated.status).toBe('MAINTENANCE');
    });

    it('re-derives the true status instead of trusting a hand-set AVAILABLE', async () => {
      // org.wholeUnitId has an ACTIVE lease (org.leaseId), so the true state is
      // OCCUPIED even though the fixture leaves the column at its default.
      const updated = await inOrg(() =>
        properties.updateUnit(org.wholeUnitId, org.userId, {
          status: 'AVAILABLE',
        } as never),
      );
      expect(updated.status).toBe('OCCUPIED');
    });
  });

  describe('deleteUnit lease dependency', () => {
    it('rejects delete while the unit has an ACTIVE lease', async () => {
      const unit = await createUnit('Delete test unit (active lease)');
      await createLeaseOnUnit(unit.id, 'ACTIVE');

      await expect(
        inOrg(() => properties.deleteUnit(unit.id, org.userId)),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects delete while the unit has a PENDING_MOVE_IN lease (the fixed gap)', async () => {
      const unit = await createUnit('Delete test unit (pending-move-in lease)');
      await createLeaseOnUnit(unit.id, 'PENDING_MOVE_IN');

      await expect(
        inOrg(() => properties.deleteUnit(unit.id, org.userId)),
      ).rejects.toThrow(ConflictException);
    });

    it('allows delete when the unit has no live lease', async () => {
      const unit = await createUnit('Delete test unit (no lease)');

      await inOrg(() => properties.deleteUnit(unit.id, org.userId));

      const deleted = await runAsSystem('test: confirm soft delete', () =>
        prisma.unit.findUnique({ where: { id: unit.id } }),
      );
      expect(deleted?.deletedAt).not.toBeNull();
    });
  });
});
