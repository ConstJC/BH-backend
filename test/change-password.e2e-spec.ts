import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuthService } from '../src/auth/auth.service';
import { runAsSystem } from '../src/common/scope/org-scope.context';
import {
  createOrgGraph,
  destroyOrgGraph,
  FIXTURE_PASSWORD,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

const NEW_PASSWORD = 'BrandNewPassw0rd!';

describe('change password', () => {
  let prisma: PrismaService;
  let auth: AuthService;
  let org: OrgGraph;
  let email: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    prisma = moduleRef.get(PrismaService, { strict: false });
    auth = moduleRef.get(AuthService, { strict: false });
    await prisma.$connect();
    org = await createOrgGraph(prisma, 'chgpw');
    const user = await prisma.user.findFirstOrThrow({
      where: { id: org.userId },
    });
    email = user.email;
  }, 180_000);

  afterAll(async () => {
    if (org) await destroyOrgGraph(prisma, org);
    await prisma.onModuleDestroy();
  }, 60_000);

  const change = (currentPassword: string, newPassword: string) =>
    runAsSystem('test', () =>
      auth.changePassword(org.userId, { currentPassword, newPassword }),
    );

  it('rejects a wrong current password with 400, never 401', async () => {
    // A 401 would make the frontend treat the session as expired and log out.
    await expect(
      change('not-the-password', NEW_PASSWORD),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects reusing the current password', async () => {
    await expect(
      change(FIXTURE_PASSWORD, FIXTURE_PASSWORD),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('changes the password, revokes refresh tokens, and the old one stops working', async () => {
    await runAsSystem('test', () =>
      auth.login({ email, password: FIXTURE_PASSWORD }),
    );
    const before = await runAsSystem('test', () =>
      prisma.refreshToken.count({ where: { userId: org.userId } }),
    );
    expect(before).toBeGreaterThan(0);

    await change(FIXTURE_PASSWORD, NEW_PASSWORD);

    const after = await runAsSystem('test', () =>
      prisma.refreshToken.count({ where: { userId: org.userId } }),
    );
    expect(after).toBe(0);

    await expect(
      runAsSystem('test', () =>
        auth.login({ email, password: FIXTURE_PASSWORD }),
      ),
    ).rejects.toBeDefined();
    const ok = await runAsSystem('test', () =>
      auth.login({ email, password: NEW_PASSWORD }),
    );
    expect(ok.accessToken).toBeTruthy();
  });
});
