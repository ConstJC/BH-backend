import { UnprocessableEntityException } from '@nestjs/common';

export const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

export const addDays = (date: Date, days: number): Date =>
  new Date(date.getTime() + days * 86_400_000);

/** Parses 'YYYY-MM-DD', refusing dates that roll over (2026-02-30). */
export function parseDay(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || isoDay(date) !== value) {
    throw new UnprocessableEntityException(`Invalid date: ${value}`);
  }
  return date;
}
