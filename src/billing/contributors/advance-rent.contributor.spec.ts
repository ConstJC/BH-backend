import { InvoiceLineType, Prisma } from '../../generated/prisma/client';
import {
  AdvanceRentContributor,
  advanceCredit,
} from './advance-rent.contributor';
import type {
  ContributionContext,
  InvoiceLineDraft,
} from '../invoice-line-contributor';

const dec = (v: string | number) => new Prisma.Decimal(v);

describe('advanceCredit', () => {
  it('uses the whole rent charge while advance remains', () => {
    expect(
      String(
        advanceCredit({
          rentCharged: dec(3300),
          advanceTotal: dec(3300),
          alreadyApplied: dec(0),
        }),
      ),
    ).toBe('3300');
  });

  it('is capped by what is left of the advance', () => {
    expect(
      String(
        advanceCredit({
          rentCharged: dec(3300),
          advanceTotal: dec(3300),
          alreadyApplied: dec(1760),
        }),
      ),
    ).toBe('1540');
  });

  it('is zero once the advance is used up', () => {
    expect(
      advanceCredit({
        rentCharged: dec(3300),
        advanceTotal: dec(3300),
        alreadyApplied: dec(3300),
      }).isZero(),
    ).toBe(true);
  });

  it('is zero when no rent is charged', () => {
    expect(
      advanceCredit({
        rentCharged: dec(0),
        advanceTotal: dec(3300),
        alreadyApplied: dec(0),
      }).isZero(),
    ).toBe(true);
  });

  it('carries a prorated first month into the second', () => {
    // 1 month advance of 3300; the first invoice charges 1760 (16/30 days).
    const first = advanceCredit({
      rentCharged: dec(1760),
      advanceTotal: dec(3300),
      alreadyApplied: dec(0),
    });
    const second = advanceCredit({
      rentCharged: dec(3300),
      advanceTotal: dec(3300),
      alreadyApplied: first,
    });
    expect(String(first.plus(second))).toBe('3300');
  });
});

function setup(opts: { advance: number | null; applied?: number }) {
  const aggregate = jest
    .fn()
    .mockImplementation(({ where }: { where: { sourceType: string } }) =>
      Promise.resolve({
        _sum: {
          amount:
            where.sourceType === 'lease_commit'
              ? opts.advance == null
                ? null
                : dec(opts.advance)
              : opts.applied
                ? dec(-opts.applied)
                : null,
        },
      }),
    );
  const tx = { invoiceLine: { aggregate } };
  const rent = (amount: number): InvoiceLineDraft => ({
    lineType: InvoiceLineType.RENT,
    description: 'Rent',
    quantity: dec(1),
    unitRate: dec(amount),
    amount: dec(amount),
    sourceType: 'lease_rent_schedule',
  });
  const run = (drafts: InvoiceLineDraft[]) =>
    new AdvanceRentContributor().contribute({
      lease: { id: 'lease1' },
      period: {
        periodStart: new Date('2026-12-01T00:00:00.000Z'),
        periodEnd: new Date('2026-12-31T00:00:00.000Z'),
      },
      tx,
      currencyCode: 'PHP',
      drafts,
    } as unknown as ContributionContext);
  return { run, rent, aggregate };
}

describe('AdvanceRentContributor', () => {
  it('adds a negative credit line for the rent it covers', async () => {
    const { run, rent } = setup({ advance: 3300 });
    const [line] = await run([rent(3300)]);
    expect(line.lineType).toBe('CREDIT');
    expect(String(line.amount)).toBe('-3300');
    expect(line.sourceType).toBe('advance_rent_credit');
    expect(line.sourceId).toBe('lease1');
  });

  it('only credits rent, not other charges on the invoice', async () => {
    const { run, rent } = setup({ advance: 6600 });
    const addon: InvoiceLineDraft = {
      ...rent(500),
      lineType: InvoiceLineType.ADDON_FLAT,
    };
    const [line] = await run([rent(3300), addon]);
    expect(String(line.amount)).toBe('-3300');
  });

  it('credits only what remains after earlier invoices', async () => {
    const { run, rent } = setup({ advance: 3300, applied: 1760 });
    const [line] = await run([rent(3300)]);
    expect(String(line.amount)).toBe('-1540');
  });

  it('adds nothing when there was no advance, or it was all used', async () => {
    expect(
      await setup({ advance: null }).run([setup({ advance: null }).rent(3300)]),
    ).toEqual([]);
    const used = setup({ advance: 3300, applied: 3300 });
    expect(await used.run([used.rent(3300)])).toEqual([]);
  });

  it('adds nothing, and reads nothing, when the invoice has no rent', async () => {
    const { run, aggregate } = setup({ advance: 3300 });
    expect(await run([])).toEqual([]);
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('ignores a voided advance invoice', async () => {
    const { run, rent, aggregate } = setup({ advance: 3300 });
    await run([rent(3300)]);
    const where = (
      aggregate.mock.calls[0] as [{ where: { invoice: { status: unknown } } }]
    )[0].where;
    expect(where.invoice.status).toEqual({ not: 'VOID' });
  });
});
