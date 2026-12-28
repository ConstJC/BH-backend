import {
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { PlanAccessGuard } from './plan-access.guard';
import type { AccessControlService } from './access-control.service';
import { RequirePaidFeature } from './decorators/require-paid-feature.decorator';
import { RequirePermission } from './decorators/require-permission.decorator';

class Routes {
  @RequirePaidFeature('UTILITY_READING_RECORD')
  static paid() {}

  @RequirePermission('TENANT_VIEW')
  static ordinary() {}

  static open() {}
}

function setup(opts: { flag: boolean; permissions?: string[] }) {
  const getAccessContext = jest.fn().mockResolvedValue({
    planName: 'Test',
    menus: [],
    permissions: opts.permissions ?? [],
    menuSet: new Set<string>(),
    permissionSet: new Set(opts.permissions ?? []),
  });
  const guard = new PlanAccessGuard(
    new Reflector(),
    {
      get: () => opts.flag,
    } as unknown as ConfigService,
    {
      resolvePropertyGroupIdFromRequest: jest.fn().mockResolvedValue('pg1'),
      getAccessContext,
    } as unknown as AccessControlService,
  );
  const run = (handler: () => void, userType = 'LANDLORD') =>
    guard.canActivate({
      getHandler: () => handler,
      getClass: () => Routes,
      switchToHttp: () => ({
        getRequest: () => ({ user: { userType }, params: { pgId: 'pg1' } }),
      }),
    } as unknown as ExecutionContext);
  return { run, getAccessContext };
}

// Decorator metadata lives on the method function itself, so the guard has to be
// handed that exact function, unbound, just as Nest does.
/* eslint-disable @typescript-eslint/unbound-method */
const routes = {
  paid: Routes.paid,
  ordinary: Routes.ordinary,
  open: Routes.open,
};
/* eslint-enable @typescript-eslint/unbound-method */

describe('PlanAccessGuard', () => {
  it('lets a route with no requirement through without a lookup', async () => {
    const { run, getAccessContext } = setup({ flag: true });
    await expect(run(routes.open)).resolves.toBe(true);
    expect(getAccessContext).not.toHaveBeenCalled();
  });

  it('keeps ordinary permissions a no-op while the flag is off (D-12)', async () => {
    const { run, getAccessContext } = setup({ flag: false });
    await expect(run(routes.ordinary)).resolves.toBe(true);
    expect(getAccessContext).not.toHaveBeenCalled();
  });

  it('answers 403 for an ordinary permission the plan lacks, flag on', async () => {
    const { run } = setup({ flag: true, permissions: [] });
    await expect(run(routes.ordinary)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('checks a paid feature even when the flag is off', async () => {
    const { run } = setup({ flag: false, permissions: [] });
    await expect(run(routes.paid)).rejects.toBeInstanceOf(HttpException);
  });

  it('answers 402 PLAN_ACCESS_DENIED for a paid feature the plan lacks', async () => {
    const { run } = setup({ flag: false, permissions: [] });
    const error = (await run(routes.paid).catch(
      (e: unknown) => e,
    )) as HttpException;
    expect(error.getStatus()).toBe(HttpStatus.PAYMENT_REQUIRED);
    expect(error.getResponse()).toMatchObject({
      error: {
        code: 'PLAN_ACCESS_DENIED',
        details: { permission: 'UTILITY_READING_RECORD' },
      },
    });
  });

  it('allows a paid feature the plan includes', async () => {
    const { run } = setup({
      flag: false,
      permissions: ['UTILITY_READING_RECORD'],
    });
    await expect(run(routes.paid)).resolves.toBe(true);
  });

  it('never blocks a platform admin', async () => {
    const { run } = setup({ flag: false, permissions: [] });
    await expect(run(routes.paid, 'SYSTEM_ADMIN')).resolves.toBe(true);
  });
});
