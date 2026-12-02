// Small pure helpers for the meeting page: how a closed meeting reads in the list, and the days of the last week. Kept apart
// from the component so they can be tested on their own. Dates are plain `YYYY-MM-DD` text.
import { isPlanning, type MeetingSnapshot, type PlanningSnapshot } from './meeting-data.js';
import type { PlanTask } from './traction-data.js';

/** The date this many days from the given one. */
export function shiftDay(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The to-dos due in the seven days up to and including the meeting's day, leaving out ones put away, and how many are done. */
export function lastWeeksTodos(todos: PlanTask[], heldOn: string): { done: number; total: number; rate: number | null } {
  const from = shiftDay(heldOn, -6);
  const due = todos.filter(t => t.dueOn !== null && t.dueOn >= from && t.dueOn <= heldOn && t.status !== 'cancelled');
  const done = due.filter(t => t.status === 'done').length;
  return { done, total: due.length, rate: due.length === 0 ? null : Math.round((done / due.length) * 100) };
}

/** A closed meeting in a line: numbers off track, rocks on track, to-dos done, issues solved. */
export function snapshotSummary(s: MeetingSnapshot | PlanningSnapshot): string {
  if (isPlanning(s)) return planningSummary(s);
  const judged = s.scorecard.filter(r => r.onTrack !== null);
  const off = judged.filter(r => r.onTrack === false).length;
  const rocks = s.rocks.items;
  const onTrack = rocks.filter(r => r.status === 'on_track' || r.status === 'done').length;
  const parts = [
    judged.length === 0 ? 'No numbers judged' : `${off} of ${judged.length} numbers off track`,
    rocks.length === 0 ? 'no rocks' : `${onTrack} of ${rocks.length} rocks on track`,
    s.todos.rate === null ? 'no to-dos due' : `${s.todos.rate}% of to-dos done`,
    `${s.issues.solved.length} issue${s.issues.solved.length === 1 ? '' : 's'} solved`,
  ];
  return parts.join(', ');
}

/** A closed planning meeting in a line: rocks done, carried and set, the health ratings' average, issues solved. */
export function planningSummary(s: PlanningSnapshot): string {
  const done = s.rocks.filter(r => r.status === 'done').length;
  const carried = s.rocks.filter(r => r.carried).length;
  const ratings = Object.values(s.health);
  const average = ratings.length === 0 ? null : Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10;
  const parts = [
    `${done} of ${s.rocks.length} rocks done`,
    `${carried} carried on`,
    `${s.nextRocks.length} set for the next quarter`,
    average === null ? 'not rated' : `health ${average} of 5`,
  ];
  if (s.goals) parts.push(`${s.goals.reviewed.filter(g => g.status === 'done').length} of ${s.goals.reviewed.length} goals done`);
  return parts.join(', ');
}
