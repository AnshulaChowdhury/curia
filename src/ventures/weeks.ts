// weeks.ts — the scorecard's weeks (ADR-089). A week runs Monday to Sunday and is named by its Monday, as plain
// `YYYY-MM-DD` text. The sums are done on calendar days in UTC, so no timezone moves a week; only "which week is it now"
// depends on the business's own timezone, and the caller works that out.

import { parseDay } from './quarters.js';

const DAY_MS = 86_400_000;

const toMs = (date: string): number => {
  const d = parseDay(date);
  if (!d) throw new RangeError(`not a date: ${date}`);
  return Date.UTC(d.year, d.month - 1, d.day);
};
const fromMs = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The Monday of the week that holds this date. */
export function mondayOf(date: string): string {
  const ms = toMs(date);
  // getUTCDay: Sunday 0 … Saturday 6. Days since Monday: Monday 0 … Sunday 6.
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  return fromMs(ms - sinceMonday * DAY_MS);
}

/** True when the date is a real Monday. */
export function isMonday(date: string): boolean {
  return parseDay(date) !== null && mondayOf(date) === date;
}

/** The Monday this many weeks after (or, if negative, before) the given Monday. */
export function shiftWeeks(monday: string, weeks: number): string {
  return fromMs(toMs(monday) + weeks * 7 * DAY_MS);
}

/** The `count` weeks ending with the one that starts on `lastMonday`, oldest first. */
export function weeksEndingAt(lastMonday: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftWeeks(lastMonday, i - (count - 1)));
}

/** The last day (Sunday) of the week that starts on this Monday. */
export function sundayOf(monday: string): string {
  return fromMs(toMs(monday) + 6 * DAY_MS);
}
