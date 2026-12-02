// Small pure helpers for the scorecard page: how a number and a goal read, and the weeks. Kept apart from the component so
// they can be tested on their own. Weeks are named by their Monday as plain `YYYY-MM-DD` text.
import type { Cell, Measurable } from './scorecard-data.js';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Apr 7" for the week that starts on that Monday. */
export function weekLabel(monday: string): string {
  const [, m, d] = monday.split('-').map(Number) as [number, number, number];
  return `${SHORT_MONTHS[m - 1]} ${d}`;
}

/** The Monday this many weeks from the given one. */
export function shiftWeek(monday: string, weeks: number): string {
  const [y, m, d] = monday.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + weeks * 7)).toISOString().slice(0, 10);
}

/** A number as the measurable's unit shows it: money with its currency, percent with a sign, hours with an h. */
export function formatValue(m: Pick<Measurable, 'unit' | 'currency'>, value: number | null): string {
  if (value === null) return '';
  if (m.unit === 'currency' && m.currency) {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: m.currency, maximumFractionDigits: Number.isInteger(value) ? 0 : 2 }).format(value);
    } catch {
      return `${m.currency} ${value}`;
    }
  }
  const plain = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 }).format(value);
  if (m.unit === 'percent') return `${plain}%`;
  if (m.unit === 'hours') return `${plain} h`;
  return plain;
}

/** What good looks like, in words: "at least $1,000", "at most 5", "between 20% and 30%", or "" with no target. */
export function goalLabel(m: Measurable): string {
  if (m.target === null) return '';
  const low = formatValue(m, m.target);
  if (m.direction === 'at_least') return `at least ${low}`;
  if (m.direction === 'at_most') return `at most ${low}`;
  return `between ${low} and ${formatValue(m, m.targetHigh ?? m.target)}`;
}

/** How a cell reads in the grid: the number, "2 of 3" for a roll-up still missing some, or nothing. */
export function cellText(m: Measurable, cell: Cell | undefined): string {
  if (!cell) return '';
  if (cell.value !== null) return formatValue(m, cell.value);
  if (cell.reported && cell.reported.have > 0) return `${cell.reported.have} of ${cell.reported.total}`;
  return '';
}

/** What the source says about a pulled week, in words: still open, may still change, or nothing to report. Empty when not pulled. */
export function pulledNote(cell: Cell | undefined): string {
  const p = cell?.pulled;
  if (!p) return '';
  if (p.state === 'missing') return 'The source had no number for this week.';
  if (p.state === 'partial') return 'The week is not over: this is what the source says so far.';
  return p.provisional ? 'The source says this for now; late entries can still change it.' : '';
}

/** The CSS state of a cell: on track, off track, or neither. */
export const cellState = (cell: Cell | undefined): 'on' | 'off' | 'none' => (cell?.onTrack === true ? 'on' : cell?.onTrack === false ? 'off' : 'none');
