import { describe, it, expect } from 'vitest';
import type { Goal, PlanTask, Rock } from './traction-data.js';
import { fiscalYearOf, groupRocks, isFinished, openGoals, progressOf, quarterLabel, shiftQuarterStart, shortDay, tasksOf } from './traction-utils.js';

const task = (id: string, over: Partial<PlanTask> = {}): PlanTask => ({
  taskId: id, nodeId: 'n', kind: 'rock_task', rockId: 'r1', goalId: null, issueId: null, title: id, description: '', owner: 'owner', status: 'open', dueOn: null,
  createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z', ...over,
});
const rock = (id: string, over: Partial<Rock> = {}): Rock => ({
  id, nodeId: 'n', goalId: null, title: id, doneDefinition: '', owner: 'owner', isCompanyRock: false, quarterStart: '2031-04-01', dueOn: '2031-06-30',
  status: 'on_track', carriedFromId: null, position: 0, ...over,
});

describe('quarters', () => {
  it('moves by whole quarters across years and labels them, also across the new year', () => {
    expect(shiftQuarterStart('2026-10-01', 1)).toBe('2027-01-01');
    expect(shiftQuarterStart('2027-01-01', -1)).toBe('2026-10-01');
    expect(shiftQuarterStart('2026-11-01', 1)).toBe('2027-02-01');
    expect(quarterLabel({ start: '2026-10-01', end: '2026-12-31' })).toBe('Oct to Dec 2026');
    expect(quarterLabel({ start: '2026-11-01', end: '2027-01-31' })).toBe('Nov 2026 to Jan 2027');
    expect(shortDay('2031-06-30')).toBe('Jun 30, 2031');
    expect(shortDay(null)).toBe('');
  });
});

describe('tasks and rocks', () => {
  it('lists the tasks of one rock or goal with finished ones last, and ignores others\'', () => {
    const tasks = [task('a', { status: 'done' }), task('b'), task('c', { rockId: 'r2' }), task('d', { kind: 'goal_task', rockId: null, goalId: 'g1' })];
    expect(tasksOf(tasks, { rockId: 'r1' }).map(t => t.taskId)).toEqual(['b', 'a']);
    expect(tasksOf(tasks, { goalId: 'g1' }).map(t => t.taskId)).toEqual(['d']);
    expect(isFinished(task('x', { status: 'cancelled' }))).toBe(true);
    expect(isFinished(task('x', { status: 'in_progress' }))).toBe(false);
  });

  it('counts done among tasks not put away', () => {
    expect(progressOf([task('a', { status: 'done' }), task('b'), task('c', { status: 'cancelled' })])).toEqual({ done: 1, total: 2 });
    expect(progressOf([])).toEqual({ done: 0, total: 0 });
  });

  it('groups company rocks apart and offers only goals that were not dropped', () => {
    const grouped = groupRocks([rock('a'), rock('b', { isCompanyRock: true })]);
    expect([grouped.company.map(r => r.id), grouped.individual.map(r => r.id)]).toEqual([['b'], ['a']]);
    const goals = [{ id: 'g1', status: 'open' }, { id: 'g2', status: 'dropped' }] as Goal[];
    expect(openGoals(goals).map(g => g.id)).toEqual(['g1']);
  });
});

describe('fiscalYearOf', () => {
  it('runs from the month the year starts to the month before', () => {
    expect(fiscalYearOf('2026-12-15', 1)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(fiscalYearOf('2027-02-10', 4)).toEqual({ start: '2026-04-01', end: '2027-03-31' });
    expect(fiscalYearOf('2026-03-31', 4)).toEqual({ start: '2025-04-01', end: '2026-03-31' });
  });
});
