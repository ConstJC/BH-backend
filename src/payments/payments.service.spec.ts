import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { InvoicesService } from '../billing/invoices.service';
import { PaymentsService } from './payments.service';
import type { PrismaService } from '../prisma/prisma.service';

jest.mock('../deposits/deposit-collection', () => ({
  recordDepositCollected: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../common/helpers/audit.helper', () => ({
  createAuditTrail: jest.fn().mockResolvedValue(undefined),
}));

const dec = (value: string) => new Prisma.Decimal(value);

type Alloc = { id: string; invoiceId: string; amount: Prisma.Decimal };

function setup(opts: {
  status?: string;
  alreadyRefunded?: string | null;
  allocations?: Alloc[];
}) {
  const payment = {
    id: 'pay1',
    propertyGroupId: 'pg1',
    amount: dec('1500.00'),
    currencyCode: 'PHP',
    method: 'GCASH',
    status: opts.status ?? 'CONFIRMED',
    version: 3,
  };
  const tx = {
    paymentRefund: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: {
          amount:
            opts.alreadyRefunded == null ? null : dec(opts.alreadyRefunded),
        },
      }),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: { amount: Prisma.Decimal } }) =>
          Promise.resolve({ id: 'ref1', amount: data.amount }),
        ),
    },
    paymentAllocation: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          opts.allocations ?? [
            { id: 'a1', invoiceId: 'inv1', amount: dec('1500.00') },
          ],
        ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: { update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    payment: { findUnique: jest.fn().mockResolvedValue(payment) },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const service = new PaymentsService(prisma as unknown as PrismaService);
  // The final re-read is not what is under test.
  jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'pay1' } as never);
  const refreshStatus = jest
    .spyOn(InvoicesService, 'refreshStatus')
    .mockResolvedValue(undefined as never);
  return { service, tx, refreshStatus };
}

const createArgs = (tx: ReturnType<typeof setup>['tx']) =>
  (
    tx.paymentRefund.create.mock.calls[0] as [{ data: Record<string, unknown> }]
  )[0].data;

describe('PaymentsService.refund', () => {
  afterEach(() => jest.restoreAllMocks());

  it('writes a refund record for the full captured amount', async () => {
    const { service, tx } = setup({});
    await service.refund('pay1', 'user1', { reason: 'Duplicate transfer' });

    const data = createArgs(tx);
    expect(String(data.amount)).toBe('1500');
    expect(data).toMatchObject({
      propertyGroupId: 'pg1',
      paymentId: 'pay1',
      currencyCode: 'PHP',
      reason: 'Duplicate transfer',
      recordedBy: 'user1',
    });
  });

  it('defaults the refund method to how the payment came in', async () => {
    const { service, tx } = setup({});
    await service.refund('pay1', 'user1', { reason: 'Duplicate transfer' });
    expect(createArgs(tx).method).toBe('GCASH');
  });

  it('keeps the method, date, reference and proof the owner gives', async () => {
    const { service, tx } = setup({});
    const refundedAt = new Date('2026-12-20T00:00:00.000Z');
    await service.refund('pay1', 'user1', {
      reason: 'Overpaid',
      method: 'CASH' as never,
      refundedAt,
      reference: 'OR-118',
      proofUrl: 'https://example.test/slip.jpg',
    });
    expect(createArgs(tx)).toMatchObject({
      method: 'CASH',
      refundedAt,
      reference: 'OR-118',
      proofUrl: 'https://example.test/slip.jpg',
    });
  });

  it('refunds only what is left after earlier refunds', async () => {
    const { service, tx } = setup({ alreadyRefunded: '500.00' });
    await service.refund('pay1', 'user1', { reason: 'Balance' });
    expect(String(createArgs(tx).amount)).toBe('1000');
  });

  it('refuses a payment that is already refunded in full', async () => {
    const { service, tx } = setup({ alreadyRefunded: '1500.00' });
    await expect(
      service.refund('pay1', 'user1', { reason: 'Again' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.paymentRefund.create).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it('refuses a payment that is not confirmed, without opening a transaction', async () => {
    const { service, tx } = setup({ status: 'REJECTED' });
    await expect(
      service.refund('pay1', 'user1', { reason: 'Nope' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.paymentRefund.aggregate).not.toHaveBeenCalled();
  });

  it('reverses allocations and marks the payment refunded in the same transaction', async () => {
    const { service, tx, refreshStatus } = setup({});
    await service.refund('pay1', 'user1', { reason: 'Duplicate transfer' });
    expect(tx.paymentAllocation.updateMany).toHaveBeenCalled();
    expect(tx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'REFUNDED' }) as unknown,
      }),
    );
    expect(refreshStatus).toHaveBeenCalledWith(tx, 'inv1');
  });

  describe('partial refunds', () => {
    const twoInvoices: Alloc[] = [
      // Newest first, the order the service reads them in.
      { id: 'a2', invoiceId: 'inv2', amount: dec('900.00') },
      { id: 'a1', invoiceId: 'inv1', amount: dec('600.00') },
    ];

    it('records the amount asked for and leaves the payment confirmed', async () => {
      const { service, tx } = setup({ allocations: [] });
      await service.refund('pay1', 'user1', {
        reason: 'Overcharged',
        amount: 400,
      });
      expect(String(createArgs(tx).amount)).toBe('400');
      expect(tx.payment.update).not.toHaveBeenCalled();
    });

    it('does not touch allocations the payment can still cover', async () => {
      // 1500 captured, 600 allocated: refunding 400 leaves 1100 >= 600.
      const { service, tx, refreshStatus } = setup({
        allocations: [{ id: 'a1', invoiceId: 'inv1', amount: dec('600.00') }],
      });
      await service.refund('pay1', 'user1', { reason: 'x', amount: 400 });
      expect(tx.paymentAllocation.updateMany).not.toHaveBeenCalled();
      expect(refreshStatus).not.toHaveBeenCalled();
    });

    it('unwinds the newest allocation first, in part when that is enough', async () => {
      // Allocated 1500 = whole payment. Refund 500 leaves 1000: take 500 back,
      // all from the newest allocation (900 -> 400).
      const { service, tx, refreshStatus } = setup({
        allocations: twoInvoices,
      });
      await service.refund('pay1', 'user1', { reason: 'x', amount: 500 });
      expect(tx.paymentAllocation.updateMany).toHaveBeenCalledTimes(1);
      const call = tx.paymentAllocation.updateMany.mock.calls[0] as [
        { where: { id: string }; data: { amount: Prisma.Decimal } },
      ];
      expect(call[0].where.id).toBe('a2');
      expect(String(call[0].data.amount)).toBe('400');
      expect(refreshStatus).toHaveBeenCalledTimes(1);
      expect(refreshStatus).toHaveBeenCalledWith(tx, 'inv2');
      expect(tx.payment.update).not.toHaveBeenCalled();
    });

    it('removes a whole allocation and cuts into the next when needed', async () => {
      // Refund 1100 leaves 400: reverse 1100 = all of a2 (900) + 200 of a1.
      const { service, tx, refreshStatus } = setup({
        allocations: twoInvoices,
      });
      await service.refund('pay1', 'user1', { reason: 'x', amount: 1100 });
      const calls = tx.paymentAllocation.updateMany.mock.calls as [
        { where: { id: string }; data: Record<string, unknown> },
      ][];
      expect(calls[0][0].where.id).toBe('a2');
      expect(calls[0][0].data.deletedAt).toBeInstanceOf(Date);
      expect(calls[1][0].where.id).toBe('a1');
      expect(String(calls[1][0].data.amount)).toBe('400');
      expect(refreshStatus).toHaveBeenCalledTimes(2);
    });

    it('marks the payment refunded once the last part goes back', async () => {
      const { service, tx } = setup({
        alreadyRefunded: '1000.00',
        allocations: [],
      });
      await service.refund('pay1', 'user1', { reason: 'x', amount: 500 });
      expect(tx.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'REFUNDED' }) as unknown,
        }),
      );
    });

    it('refuses more than is left, with the refundable amount', async () => {
      const { service, tx } = setup({ alreadyRefunded: '1000.00' });
      await expect(
        service.refund('pay1', 'user1', { reason: 'x', amount: 501 }),
      ).rejects.toMatchObject({
        response: {
          code: 'REFUND_EXCEEDS_PAYMENT',
          details: { refundable: '500.00' },
        },
      });
      expect(tx.paymentRefund.create).not.toHaveBeenCalled();
      expect(tx.paymentAllocation.updateMany).not.toHaveBeenCalled();
    });
  });
});
