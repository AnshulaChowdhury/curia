// Small pure helpers for the plan pages: quarters, labels and grouping. Kept apart from the components so they can be
// tested on their own. Dates are plain `YYYY-MM-DD` text, summed on year and month so no timezone moves a day.
import type { Goal, PlanTask, Rock } from './traction-data.js';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The first day of the quarter this many quarters from the one starting on `start`. Quarters are three months. */
export function shiftQuarterStart(start: string, quarters: number): string {
  const [y, m] = start.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + quarters * 3;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

/** "Oct to Dec 2026", or "Nov 2026 to Jan 2027" when the quarter crosses the new year. */
export function quarterLabel(quarter: { start: string; end: string }): string {
  const [sy, sm] = quarter.start.split('-').map(Number) as [number, number];
  const [ey, em] = quarter.end.split('-').map(Number) as [number, number];
  return sy === ey ? `${SHORT_MONTHS[sm - 1]} to ${SHORT_MONTHS[em - 1]} ${sy}` : `${SHORT_MONTHS[sm - 1]} ${sy} to ${SHORT_MONTHS[em - 1]} ${ey}`;
}

/** "Dec 31, 2026" for a plain date. */
export function shortDay(date: string | null): string {
  if (!date) return '';
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${SHORT_MONTHS[m - 1]} ${d}, ${y}`;
}

/** Tasks tied to one rock or goal, finished ones last, otherwise in the order they were made. */
export function tasksOf(tasks: PlanTask[], parent: { rockId: string } | { goalId: string }): PlanTask[] {
  const mine = tasks.filter(t => ('rockId' in parent ? t.rockId === parent.rockId : t.goalId === parent.goalId));
  return [...mine].sort((a, b) => Number(isFinished(a)) - Number(isFinished(b)));
}

export const isFinished = (t: Pick<PlanTask, 'status'>): boolean => t.status === 'done' || t.status === 'cancelled';

/** Company rocks first, then the rest; the server already orders each group. */
export function groupRocks(rocks: Rock[]): { company: Rock[]; individual: Rock[] } {
  return { company: rocks.filter(r => r.isCompanyRock), individual: rocks.filter(r => !r.isCompanyRock) };
}

/** Goals that can still take a rock: not dropped. */
export const openGoals = (goals: Goal[]): Goal[] => goals.filter(g => g.status !== 'dropped');

/** Done and total among tasks that were not put away, for "2 of 5". */
export function progressOf(tasks: PlanTask[]): { done: number; total: number } {
  const live = tasks.filter(t => t.status !== 'cancelled');
  return { done: live.filter(t => t.status === 'done').length, total: live.length };
}

/** The last day of a month, as `YYYY-MM-DD`. */
function lastDay(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** The fiscal year that holds a date: from the first day of the month it starts in to the last day of the month before. */
export function fiscalYearOf(date: string, fiscalStartMonth: number): { start: string; end: string } {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const startYear = m >= fiscalStartMonth ? y : y - 1;
  const endMonth = fiscalStartMonth === 1 ? 12 : fiscalStartMonth - 1;
  return { start: `${String(startYear).padStart(4, '0')}-${String(fiscalStartMonth).padStart(2, '0')}-01`, end: lastDay(fiscalStartMonth === 1 ? startYear : startYear + 1, endMonth) };
}
