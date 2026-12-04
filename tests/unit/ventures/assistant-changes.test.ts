import { describe, it, expect } from 'vitest';
import { readChanges, describe as view, MAX_CHANGES } from '../../../src/ventures/assistant/proposal-store.js';

describe('reading what the assistant proposed', () => {
  it('keeps only the fields each kind takes, and drops empty ones', () => {
    const [c] = readChanges([{ kind: 'todo', title: 'Call', owner: 'owner', extra: 'x', description: null, id: 'abc' }]);
    expect(c).toEqual({ kind: 'todo', fields: { title: 'Call', owner: 'owner' } });
  });
  it('lets a goal or rock be named and pointed at by a later change only', () => {
    expect(readChanges([{ kind: 'goal', ref: 'g', title: 'a', owner: 'owner', targetDate: '2027-01-01' }, { kind: 'rock', title: 'b', owner: 'owner', quarterStart: '2027-01-01', goalRef: 'g' }])).toHaveLength(2);
    expect(() => readChanges([{ kind: 'rock', title: 'b', owner: 'owner', goalRef: 'g' }])).toThrow(/proposed earlier/);
    expect(() => readChanges([{ kind: 'todo', ref: 'x', title: 'a', owner: 'owner' }])).toThrow(/only a goal or a rock/);
    expect(() => readChanges([{ kind: 'goal', ref: 'g' }, { kind: 'goal', ref: 'g' }])).toThrow(/used twice/);
    expect(() => readChanges([{ kind: 'goal', ref: 'a b' }])).toThrow(/ref must be/);
  });
  it('refuses an empty list, a long one, and things that are not changes', () => {
    expect(() => readChanges([])).toThrow(/at least one/);
    expect(() => readChanges(Array.from({ length: MAX_CHANGES + 1 }, () => ({ kind: 'todo' })))).toThrow(/at most/);
    expect(() => readChanges(['x'])).toThrow(/must be an object/);
    expect(() => readChanges([{ kind: 'vision' }])).toThrow(/kind must be one of/);
  });
  it('describes each kind in a line for the card', () => {
    expect(view({ kind: 'issue', fields: { title: 'Late', horizon: 'short_term' } })).toEqual({ kind: 'issue', title: 'Late', detail: 'short term' });
    expect(view({ kind: 'todo', fields: { title: 'Call', owner: 'curia' } }).detail).toBe('curia, due in a week');
  });
});
