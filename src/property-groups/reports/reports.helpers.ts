/**
 * Pure helpers for the landlord reports. Kept free of Prisma so the date and
 * money rules can be tested without a database.
 */

/** "2026-12" for the calendar month a moment falls in, in the given zone. */
export function monthKey(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  return `${year}-${month}`;
}

/** The last `count` month keys ending at `now`'s month, oldest first. */
export function recentMonthKeys(
  now: Date,
  count: number,
  timeZone: string,
): string[] {
  const [year, month] = monthKey(now, timeZone).split('-').map(Number);
  const keys: string[] = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const index = year * 12 + (month - 1) - back;
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    keys.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return keys;
}

/** Money as whole cents, so sums never drift. */
export function toCents(value: { toString(): string } | number | null): number {
  if (value === null) return 0;
  return Math.round(Number(value.toString()) * 100);
}

export const fromCents = (cents: number): number => cents / 100;

export const AGING_BUCKETS = [
  { key: 'NOT_DUE', label: 'Not yet due' },
  { key: 'D1_30', label: '1–30 days late' },
  { key: 'D31_60', label: '31–60 days late' },
  { key: 'D61_90', label: '61–90 days late' },
  { key: 'D90_PLUS', label: 'Over 90 days late' },
] as const;

export type AgingKey = (typeof AGING_BUCKETS)[number]['key'];

/** Whole days between two calendar dates (UTC midnight), positive when late. */
export function daysLate(dueDate: Date | null, today: Date): number {
  if (!dueDate) return 0;
  const due = Date.UTC(
    dueDate.getUTCFullYear(),
    dueDate.getUTCMonth(),
    dueDate.getUTCDate(),
  );
  const now = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  return Math.floor((now - due) / 86_400_000);
}

export function agingBucket(late: number): AgingKey {
  if (late <= 0) return 'NOT_DUE';
  if (late <= 30) return 'D1_30';
  if (late <= 60) return 'D31_60';
  if (late <= 90) return 'D61_90';
  return 'D90_PLUS';
}

export type CsvCell = string | number | null | undefined;

/**
 * One CSV cell. Text that starts with a formula character is prefixed so a
 * spreadsheet shows it instead of running it (a tenant or property name is
 * typed by users, and this file is opened in Excel).
 */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: CsvCell[][]): string {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(','));
  // The BOM makes Excel read the file as UTF-8 (peso signs, accents).
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
