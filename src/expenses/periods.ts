// periods.ts — the calendar periods expense reports are made for. Dates are YYYY-MM-DD text: a bank date has no time
// zone, so all of the arithmetic is done in UTC.

export const FREQUENCIES = ['weekly', 'biweekly', 'monthly', 'quarterly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export interface Period {
  /** First day. */
  start: string;
  /** Last day. */
  end: string;
}

const DAY_MS = 86_400_000;
/** A Monday long past. Two-week periods are counted from it, so they never shift when a setting changes. */
const ANCHOR = Date.UTC(1970, 0, 5);

/** True for a real calendar date written YYYY-MM-DD. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && iso(t) === v;
}

const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
const time = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function addDays(day: string, n: number): string {
  return iso(time(day) + n * DAY_MS);
}

/** The period holding a day. Weeks start on Monday; quarters are calendar quarters. */
export function periodOf(day: string, frequency: Frequency): Period {
  const t = time(day);
  if (frequency === 'weekly' || frequency === 'biweekly') {
    const length = frequency === 'weekly' ? 7 : 14;
    const sinceStart = (((t - ANCHOR) / DAY_MS) % length + length) % length;
    const start = t - sinceStart * DAY_MS;
    return { start: iso(start), end: iso(start + (length - 1) * DAY_MS) };
  }
  const d = new Date(t);
  const months = frequency === 'monthly' ? 1 : 3;
  const first = Math.floor(d.getUTCMonth() / months) * months;
  return {
    start: iso(Date.UTC(d.getUTCFullYear(), first, 1)),
    end: iso(Date.UTC(d.getUTCFullYear(), first + months, 0)),
  };
}

/** Today's date where the owner is. */
export function todayIn(timezone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
