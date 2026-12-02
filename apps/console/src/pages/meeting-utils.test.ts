import { describe, it, expect } from 'vitest';
import type { MeetingSnapshot } from './meeting-data.js';
import type { PlanTask } from './traction-data.js';
import { lastWeeksTodos, shiftDay, snapshotSummary } from './meeting-utils.js';

const todo = (id: string, dueOn: string | null, status = 'open'): PlanTask => ({
  taskId: id, nodeId: 'n', kind: 'todo', rockId: null, goalId: null, issueId: null, title: id, description: '', owner: 'owner', status, dueOn,
  createdAt: '2031-04-01T00:00:00Z', updatedAt: '2031-04-01T00:00:00Z',
});

describe('shiftDay', () => {
  it('moves by days across months and years', () => {
    expect(shiftDay('2031-04-07', -6)).toBe('2031-04-01');
    expect(shiftDay('2031-03-03', -6)).toBe('2031-02-25');
    expect(shiftDay('2031-01-02', -6)).toBe('2030-12-27');
    expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('lastWeeksTodos', () => {
  it('counts the to-dos due in the seven days up to the meeting, leaving out ones put away or due at other times', () => {
    const todos = [
      todo('a', '2031-04-01', 'done'), todo('b', '2031-04-07'), todo('c', '2031-04-03', 'cancelled'),
      todo('d', '2031-03-31', 'done'), todo('e', '2031-04-08', 'done'), todo('f', null, 'done'),
    ];
    expect(lastWeeksTodos(todos, '2031-04-07')).toEqual({ done: 1, total: 2, rate: 50 });
  });

  it('has no rate when nothing was due', () => {
    expect(lastWeeksTodos([], '2031-04-07')).toEqual({ done: 0, total: 0, rate: null });
  });
});

describe('snapshotSummary', () => {
  const snap = (over: Partial<MeetingSnapshot> = {}): MeetingSnapshot => ({
    week: '2031-04-07',
    scorecard: [
      { name: 'a', unit: 'count', currency: null, direction: 'at_least', target: 5, targetHigh: null, value: 3, previous: 4, onTrack: false },
      { name: 'b', unit: 'count', currency: null, direction: 'at_least', target: 5, targetHigh: null, value: 6, previous: 4, onTrack: true },
      { name: 'c', unit: 'count', currency: null, direction: 'at_least', target: null, targetHigh: null, value: 1, previous: null, onTrack: null },
    ],
    rocks: { quarterStart: '2031-04-01', items: [
      { title: 'x', owner: 'owner', status: 'on_track', isCompanyRock: false, tasksDone: 0, tasksTotal: 0 },
      { title: 'y', owner: 'owner', status: 'off_track', isCompanyRock: false, tasksDone: 0, tasksTotal: 0 },
      { title: 'z', owner: 'owner', status: 'done', isCompanyRock: false, tasksDone: 0, tasksTotal: 0 },
    ] },
    todos: { done: 3, total: 4, rate: 75 }, issues: { solved: ['one'], raised: 2, openShortTerm: 1, openLongTerm: 0 }, ...over,
  });

  it('reads a closed meeting in a line', () => {
    expect(snapshotSummary(snap())).toBe('1 of 2 numbers off track, 2 of 3 rocks on track, 75% of to-dos done, 1 issue solved');
  });

  it('says so when there is nothing to count', () => {
    expect(snapshotSummary(snap({ scorecard: [], rocks: { quarterStart: '2031-04-01', items: [] }, todos: { done: 0, total: 0, rate: null }, issues: { solved: ['a', 'b'], raised: 0, openShortTerm: 0, openLongTerm: 0 } })))
      .toBe('No numbers judged, no rocks, no to-dos due, 2 issues solved');
  });
});
