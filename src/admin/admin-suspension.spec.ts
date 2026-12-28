import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AdminService } from './admin.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { MailService } from '../mail/mail.service';
import { createAuditTrail } from '../common/helpers/audit.helper';

jest.mock('../common/helpers/audit.helper', () => ({
  createAuditTrail: jest.fn().mockResolvedValue(undefined),
}));

type Group = {
  id: string;
  isSuspended: boolean;
  suspensionReason: string | null;
  deletedAt: Date | null;
};

const group = (over: Partial<Group> = {}): Group => ({
  id: 'pg1',
  isSuspended: false,
  suspensionReason: null,
  deletedAt: null,
  ...over,
});

function setup(existing: Group | null) {
  const update = jest
    .fn()
    .mockImplementation(
      ({
        data,
      }: {
        data: { isSuspended?: boolean; deletedAt?: Date | null };
      }) =>
        Promise.resolve({
          id: 'pg1',
          pgNumber: 7,
          groupName: 'Org',
          currencyCode: 'PHP',
          timezone: 'Asia/Manila',
          deletedAt: data.deletedAt ?? null,
          isSuspended: data.isSuspended ?? false,
          updatedAt: new Date('2026-12-22T00:00:00.000Z'),
        }),
    );
  const tx = { propertyGroup: { update } };
  const prisma = {
    propertyGroup: { findUnique: jest.fn().mockResolvedValue(existing) },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const service = new AdminService(
    prisma as unknown as PrismaService,
    {} as MailService,
  );
  return { service, update };
}

const dataOf = (update: jest.Mock) =>
  (update.mock.calls[0] as [{ data: Record<string, unknown> }])[0].data;

describe('AdminService.updatePropertyGroup: suspension', () => {
  beforeEach(() => jest.clearAllMocks());

  it('holds the organization with a reason, a time and who did it', async () => {
    const { service, update } = setup(group());
    const result = await service.updatePropertyGroup('admin1', 'pg1', {
      status: 'SUSPENDED',
      suspensionReason: 'FRAUD',
      suspensionNote: 'Chargebacks',
    });

    expect(dataOf(update)).toMatchObject({
      isSuspended: true,
      suspensionReason: 'FRAUD',
      suspensionNote: 'Chargebacks',
      suspendedBy: 'admin1',
      deletedAt: null,
    });
    expect(dataOf(update).suspendedAt).toBeInstanceOf(Date);
    expect(result.status).toBe('SUSPENDED');
  });

  it('never soft-deletes the organization to suspend it', async () => {
    const { service, update } = setup(group());
    await service.updatePropertyGroup('admin1', 'pg1', {
      status: 'SUSPENDED',
      suspensionReason: 'SECURITY',
    });
    expect(dataOf(update).deletedAt).toBeNull();
  });

  it('requires a reason to suspend', async () => {
    const { service, update } = setup(group());
    await expect(
      service.updatePropertyGroup('admin1', 'pg1', { status: 'SUSPENDED' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps the first suspension time and person when the hold is re-issued', async () => {
    const { service, update } = setup(
      group({ isSuspended: true, suspensionReason: 'SECURITY' }),
    );
    await service.updatePropertyGroup('admin2', 'pg1', {
      status: 'SUSPENDED',
      suspensionReason: 'FRAUD',
    });
    const data = dataOf(update);
    expect(data.suspensionReason).toBe('FRAUD');
    expect('suspendedAt' in data).toBe(false);
    expect('suspendedBy' in data).toBe(false);
  });

  it('reinstates with a time and person, and clears the hold', async () => {
    const { service, update } = setup(group({ isSuspended: true }));
    const result = await service.updatePropertyGroup('admin1', 'pg1', {
      status: 'ACTIVE',
    });
    expect(dataOf(update)).toMatchObject({
      isSuspended: false,
      reinstatedBy: 'admin1',
      deletedAt: null,
    });
    expect(dataOf(update).reinstatedAt).toBeInstanceOf(Date);
    expect(result.status).toBe('ACTIVE');
  });

  it('reinstates an organization suspended the old way, by soft delete', async () => {
    const { service, update } = setup(
      group({ deletedAt: new Date('2026-11-01T00:00:00.000Z') }),
    );
    await service.updatePropertyGroup('admin1', 'pg1', { status: 'ACTIVE' });
    expect(dataOf(update)).toMatchObject({
      isSuspended: false,
      deletedAt: null,
      reinstatedBy: 'admin1',
    });
  });

  it('does not stamp a reinstatement on an organization that was never held', async () => {
    const { service, update } = setup(group());
    await service.updatePropertyGroup('admin1', 'pg1', { status: 'ACTIVE' });
    expect('reinstatedAt' in dataOf(update)).toBe(false);
  });

  it('writes an audit entry for every status change', async () => {
    const { service } = setup(group());
    await service.updatePropertyGroup('admin1', 'pg1', {
      status: 'SUSPENDED',
      suspensionReason: 'TERMS_VIOLATION',
    });
    expect(createAuditTrail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: 'admin1',
        tableName: 'property_groups',
        recordId: 'pg1',
      }),
    );
  });

  it('does not audit a plain rename', async () => {
    const { service } = setup(group());
    await service.updatePropertyGroup('admin1', 'pg1', { groupName: 'New' });
    expect(createAuditTrail).not.toHaveBeenCalled();
  });

  it('answers not found for an unknown organization', async () => {
    const { service } = setup(null);
    await expect(
      service.updatePropertyGroup('admin1', 'nope', { status: 'ACTIVE' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
