import {
  agingBucket,
  csvCell,
  daysLate,
  fromCents,
  monthKey,
  recentMonthKeys,
  toCents,
  toCsv,
} from './reports.helpers';

describe('report helpers', () => {
  it('buckets a month in the organization timezone, not UTC', () => {
    // 00:30 on 1 December in Manila is still 30 November in UTC.
    const moment = new Date('2026-11-30T16:30:00Z');
    expect(monthKey(moment, 'Asia/Manila')).toBe('2026-12');
    expect(monthKey(moment, 'UTC')).toBe('2026-11');
  });

  it('lists recent months oldest first and across a year boundary', () => {
    expect(recentMonthKeys(new Date('2026-02-10T00:00:00Z'), 4, 'UTC')).toEqual(
      ['2025-11', '2025-12', '2026-01', '2026-02'],
    );
    expect(recentMonthKeys(new Date('2026-12-23T00:00:00Z'), 1, 'UTC')).toEqual(
      ['2026-12'],
    );
  });

  it('adds money in cents so decimals do not drift', () => {
    expect(toCents('0.10') + toCents('0.20')).toBe(30);
    expect(fromCents(toCents('1234.56'))).toBe(1234.56);
    expect(toCents(null)).toBe(0);
  });

  it('ages an invoice by days past due', () => {
    const today = new Date('2026-12-23T10:00:00Z');
    expect(daysLate(new Date('2026-12-23T00:00:00Z'), today)).toBe(0);
    expect(daysLate(new Date('2026-12-01T00:00:00Z'), today)).toBe(22);
    expect(daysLate(null, today)).toBe(0);
    expect(agingBucket(0)).toBe('NOT_DUE');
    expect(agingBucket(-5)).toBe('NOT_DUE');
    expect(agingBucket(1)).toBe('D1_30');
    expect(agingBucket(30)).toBe('D1_30');
    expect(agingBucket(31)).toBe('D31_60');
    expect(agingBucket(61)).toBe('D61_90');
    expect(agingBucket(91)).toBe('D90_PLUS');
  });

  it('quotes CSV cells and neutralizes spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-2+3')).toBe(`'-2+3`);
    // Numbers are data, not text, so a negative amount is left alone.
    expect(csvCell(-50)).toBe('-50');
    expect(csvCell(null)).toBe('');
  });

  it('writes a header, rows, CRLF endings and a UTF-8 BOM', () => {
    expect(toCsv(['A', 'B'], [[1, 'x']])).toBe('\uFEFFA,B\r\n1,x\r\n');
  });
});
