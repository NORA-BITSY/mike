// Calendar arithmetic on ISO dates (YYYY-MM-DD), in UTC so the result never
// depends on the server's time zone. Legal holidays are not modeled: a
// business day here is any Monday to Friday.

import type { DateOffset } from "./types";

const DAY_MS = 86_400_000;

export function parseIsoDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) throw new Error("Expected an ISO date (YYYY-MM-DD)");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.getUTCMonth() !== Number(match[2]) - 1) throw new Error("Expected a valid calendar date");
  return date;
}

export function formatIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addMonthsClamped(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

function addBusinessDays(date: Date, count: number): Date {
  const step = count < 0 ? -1 : 1;
  let remaining = Math.abs(count);
  let current = date;
  while (remaining > 0) {
    current = new Date(current.getTime() + step * DAY_MS);
    const weekday = current.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return current;
}

export function addOffset(value: string, offset: DateOffset): string {
  let date = parseIsoDate(value);
  if (offset.years) date = addMonthsClamped(date, offset.years * 12);
  if (offset.months) date = addMonthsClamped(date, offset.months);
  if (offset.days) date = new Date(date.getTime() + offset.days * DAY_MS);
  if (offset.businessDays) date = addBusinessDays(date, offset.businessDays);
  return formatIsoDate(date);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((parseIsoDate(to).getTime() - parseIsoDate(from).getTime()) / DAY_MS);
}
