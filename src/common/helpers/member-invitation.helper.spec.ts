import { HttpException, HttpStatus } from '@nestjs/common';
import {
  acceptInvitationsAfterSetup,
  acceptPendingMembership,
} from './member-invitation.helper';
import * as limit from './subscription-limit.helper';
import type { PrismaService } from '../../prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';

jest.mock('./subscription-limit.helper');
const check = jest.mocked(limit.checkSubscriptionLimit);

function fakeTx(count = 1) {
  const updateMany = jest.fn().mockResolvedValue({ count });
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    propertyGroupMember: { updateMany },
  } as unknown as Prisma.TransactionClient;
  return { tx, updateMany };
}

describe('acceptPendingMembership', () => {
  beforeEach(() => check.mockReset().mockResolvedValue(undefined));

  it('re-checks the seat without asking for a new one, then accepts', async () => {
    const { tx, updateMany } = fakeTx();
    const ok = await acceptPendingMembership(tx, {
      id: 'm1',
      propertyGroupId: 'pg1',
    });
    expect(ok).toBe(true);
    expect(check).toHaveBeenCalledWith(tx, 'pg1', 'seat', { requested: 0 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'm1', acceptedAt: null, deletedAt: null },
      data: { acceptedAt: expect.any(Date) as Date },
    });
  });

  it('leaves the invitation pending when the seat no longer fits', async () => {
    check.mockRejectedValue(
      new HttpException('over', HttpStatus.PAYMENT_REQUIRED),
    );
    const { tx, updateMany } = fakeTx();
    await expect(
      acceptPendingMembership(tx, { id: 'm1', propertyGroupId: 'pg1' }),
    ).rejects.toMatchObject({ status: 402 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('reports false when someone else already answered it', async () => {
    const { tx } = fakeTx(0);
    await expect(
      acceptPendingMembership(tx, { id: 'm1', propertyGroupId: 'pg1' }),
    ).resolves.toBe(false);
  });
});

describe('acceptInvitationsAfterSetup', () => {
  beforeEach(() => check.mockReset());

  function db(pending: { id: string; propertyGroupId: string }[]) {
    const { tx } = fakeTx();
    return {
      propertyGroupMember: { findMany: jest.fn().mockResolvedValue(pending) },
      $transaction: jest.fn((fn: (t: Prisma.TransactionClient) => unknown) =>
        Promise.resolve(fn(tx)),
      ),
    } as unknown as PrismaService;
  }

  it('accepts what fits and keeps going when one seat is refused', async () => {
    check
      .mockRejectedValueOnce(
        new HttpException('over', HttpStatus.PAYMENT_REQUIRED),
      )
      .mockResolvedValueOnce(undefined);
    const result = await acceptInvitationsAfterSetup(
      db([
        { id: 'a', propertyGroupId: 'pg1' },
        { id: 'b', propertyGroupId: 'pg2' },
      ]),
      'u1',
    );
    expect(result).toEqual({ accepted: 1, stillPending: 1 });
  });

  it('does nothing for a user with no pending invitations', async () => {
    expect(await acceptInvitationsAfterSetup(db([]), 'u1')).toEqual({
      accepted: 0,
      stillPending: 0,
    });
  });
});
