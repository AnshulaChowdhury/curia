// quarters.ts — a business's quarters, counted from the month its fiscal year starts (ADR-087). A fiscal year that starts
// in April has quarters starting in April, July, October and January. Dates are plain `YYYY-MM-DD` text and the sums are
// done on year and month numbers, so no timezone can move a date to the day before or after.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface Quarter { start: string; end: string }

const pad = (n: number): string => String(n).padStart(2, '0');
const ymd = (year: number, month: number, day: number): string => `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;

/** Year and month of a `YYYY-MM-DD` date, or null if it is not a real date. */
export function parseDay(date: string): { year: number; month: number; day: number } | null {
  const m = DAY.exec(date);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= last ? { year, month, day } : null;
}

/** The last day of a month, as `YYYY-MM-DD`. */
export function lastDayOf(year: number, month: number): string {
  return ymd(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
}

/** The quarter that contains this date. `fiscalStartMonth` is 1 to 12. */
export function quarterOf(date: string, fiscalStartMonth: number): Quarter {
  const d = parseDay(date);
  if (!d) throw new RangeError(`not a date: ${date}`);
  // Months since the fiscal year began, 0 to 11, then the first month of the quarter that holds it.
  const sinceStart = (d.month - fiscalStartMonth + 12) % 12;
  const startMonthIndex = d.month - 1 - (sinceStart % 3);
  const year = d.year + Math.floor(startMonthIndex / 12);
  const month = ((startMonthIndex % 12) + 12) % 12 + 1;
  const endIndex = month - 1 + 2;
  return { start: ymd(year, month, 1), end: lastDayOf(year + Math.floor(endIndex / 12), (endIndex % 12) + 1) };
}

/** True when the date is the first day of one of the business's quarters. */
export function isQuarterStart(date: string, fiscalStartMonth: number): boolean {
  const d = parseDay(date);
  return d !== null && d.day === 1 && quarterOf(date, fiscalStartMonth).start === date;
}

/** The quarter this many quarters after (or, if negative, before) the one starting on `start`. */
export function shiftQuarter(start: string, quarters: number, fiscalStartMonth: number): Quarter {
  const d = parseDay(start);
  if (!d) throw new RangeError(`not a date: ${start}`);
  const index = d.year * 12 + (d.month - 1) + quarters * 3;
  return quarterOf(ymd(Math.floor(index / 12), (index % 12) + 1, 1), fiscalStartMonth);
}

/** The fiscal year that holds this date: from the first day of the month it starts in, to the last day of the month before. */
export function fiscalYearOf(date: string, fiscalStartMonth: number): Quarter {
  const d = parseDay(date);
  if (!d) throw new RangeError(`not a date: ${date}`);
  const startYear = d.month >= fiscalStartMonth ? d.year : d.year - 1;
  const endMonth = fiscalStartMonth === 1 ? 12 : fiscalStartMonth - 1;
  const endYear = fiscalStartMonth === 1 ? startYear : startYear + 1;
  return { start: ymd(startYear, fiscalStartMonth, 1), end: lastDayOf(endYear, endMonth) };
}
