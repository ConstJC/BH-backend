import { Prisma } from '../generated/prisma/client';
import {
  depositShortfall,
  paidTowardDeposit,
  recordDepositCollected,
} from './deposit-collection';

jest.mock('../common/helpers/audit.helper', () => ({
  createAuditTrail: jest.fn().mockResolvedValue(undefined),
}));

const dec = (value: string) => new Prisma.Decimal(value);

describe('paidTowardDeposit', () => {
  it('counts the deposit as paid first', () => {
    // ₱3,000 deposit + ₱5,000 advance; ₱3,500 paid so far.
    expect(paidTowardDeposit('3000', '3500').toString()).toBe('3000');
  });

  it('counts a partial payment in full when it is below the deposit', () => {
    expect(paidTowardDeposit('3000', '1200').toString()).toBe('1200');
  });

  it('is zero when nothing is paid or there is no deposit line', () => {
    expect(paidTowardDeposit('3000', '0').toString()).toBe('0');
    expect(paidTowardDeposit('0', '5000').toString()).toBe('0');
  });
});

describe('depositShortfall', () => {
  it('is the part not yet on the ledger', () => {
    expect(depositShortfall('3000', '1000').toString()).toBe('2000');
  });

  it('is zero when the ledger is caught up or ahead', () => {
    expect(depositShortfall('3000', '3000').toString()).toBe('0');
    expect(depositShortfall('1000', '3000').toString()).toBe('0');
  });
});

describe('recordDepositCollected', () => {
  function setup(opts: {
    invoices: Array<{ paid: string; deposit: string[] }>;
    onLedger?: string | null;
    found?: boolean;
  }) {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      invoice: {
        findUnique: jest.fn().mockResolvedValue(
          opts.found === false
            ? null
            : {
                id: 'inv1',
                leaseId: 'lease1',
                propertyGroupId: 'pg1',
                invoiceNumber: 'INV-2026-0007',
              },
        ),
        findMany: jest.fn().mockResolvedValue(
          opts.invoices.map((row) => ({
            amountPaid: dec(row.paid),
            lines: row.deposit.map((amount) => ({ amount: dec(amount) })),
          })),
        ),
      },
      depositLedger: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: {
            amount: opts.onLedger == null ? null : dec(opts.onLedger),
          },
        }),
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: unknown }) =>
            Promise.resolve({ id: 'led1', ...(data as object) }),
          ),
      },
    };
    return tx;
  }

  const written = (tx: ReturnType<typeof setup>) =>
    (
      tx.depositLedger.create.mock.calls as Array<
        [{ data: Record<string, unknown> }]
      >
    )[0][0].data;

  const run = (tx: ReturnType<typeof setup>) =>
    recordDepositCollected(tx as never, 'inv1', 'user1');

  it('records the deposit once its invoice is paid', async () => {
    const tx = setup({ invoices: [{ paid: '8000', deposit: ['3000'] }] });
    await run(tx);
    expect(tx.depositLedger.create).toHaveBeenCalledTimes(1);
    const data = written(tx);
    expect(data).toMatchObject({
      leaseId: 'lease1',
      entryType: 'COLLECTED',
      relatedInvoiceId: 'inv1',
      createdBy: 'user1',
    });
    expect(String(data.amount)).toBe('3000');
  });

  it('records only what has been paid so far', async () => {
    const tx = setup({ invoices: [{ paid: '1200', deposit: ['3000'] }] });
    await run(tx);
    expect(String(written(tx).amount)).toBe('1200');
  });

  it('writes only the missing part when a payment tops it up', async () => {
    const tx = setup({
      invoices: [{ paid: '3000', deposit: ['3000'] }],
      onLedger: '1200',
    });
    await run(tx);
    expect(String(written(tx).amount)).toBe('1800');
  });

  it('writes nothing when the ledger already shows it (also after a manual entry)', async () => {
    const tx = setup({
      invoices: [{ paid: '8000', deposit: ['3000'] }],
      onLedger: '3000',
    });
    await run(tx);
    expect(tx.depositLedger.create).not.toHaveBeenCalled();
  });

  it('does nothing for a lease with no deposit invoice', async () => {
    const tx = setup({ invoices: [] });
    await run(tx);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.depositLedger.create).not.toHaveBeenCalled();
  });

  it('does not reverse the ledger when payments later fall', async () => {
    const tx = setup({
      invoices: [{ paid: '0', deposit: ['3000'] }],
      onLedger: '3000',
    });
    await run(tx);
    expect(tx.depositLedger.create).not.toHaveBeenCalled();
  });

  it('ignores an unknown invoice', async () => {
    const tx = setup({ invoices: [], found: false });
    await run(tx);
    expect(tx.invoice.findMany).not.toHaveBeenCalled();
  });
});
