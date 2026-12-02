import { describe, it, expect } from 'vitest';
import type { Cell, Measurable } from './scorecard-data.js';
import { cellState, cellText, formatValue, goalLabel, pulledNote, shiftWeek, weekLabel } from './scorecard-utils.js';

const m = (over: Partial<Measurable> = {}): Measurable => ({
  id: 'm', nodeId: 'n', name: 'Sales', unit: 'count', currency: null, direction: 'at_least', target: 10, targetHigh: null, owner: 'owner', summable: true,
  timeAgg: 'sum', sourceKind: 'manual', position: 0, archivedAt: null, ...over,
});

describe('weeks', () => {
  it('names a week by its Monday and moves by whole weeks across months and years', () => {
    expect(weekLabel('2031-04-07')).toBe('Apr 7');
    expect(shiftWeek('2031-04-07', -1)).toBe('2031-03-31');
    expect(shiftWeek('2030-12-30', 1)).toBe('2031-01-06');
    expect(shiftWeek('2031-01-06', -2)).toBe('2030-12-23');
  });
});

describe('formatValue', () => {
  it('shows money with its currency, percent with a sign, hours with an h, and nothing for no number', () => {
    expect(formatValue(m({ unit: 'currency', currency: 'CAD' }), 1200)).toMatch(/1,?200/);
    expect(formatValue(m({ unit: 'currency', currency: 'CAD' }), 1200.5)).toMatch(/1,?200[.,]50/);
    expect(formatValue(m({ unit: 'percent' }), 12.5)).toBe('12.5%');
    expect(formatValue(m({ unit: 'hours' }), 3)).toBe('3 h');
    expect(formatValue(m({ unit: 'count' }), 0)).toBe('0');
    expect(formatValue(m(), null)).toBe('');
  });

  it('falls back to the code when the currency is not one the browser knows', () => {
    expect(formatValue(m({ unit: 'currency', currency: 'ZZZZ' }), 5)).toBe('ZZZZ 5');
  });
});

describe('goalLabel', () => {
  it('says what good looks like, and nothing when there is no target', () => {
    expect(goalLabel(m())).toBe('at least 10');
    expect(goalLabel(m({ direction: 'at_most', target: 5 }))).toBe('at most 5');
    expect(goalLabel(m({ direction: 'between', target: 20, targetHigh: 30, unit: 'percent' }))).toBe('between 20% and 30%');
    expect(goalLabel(m({ target: null }))).toBe('');
  });
});

describe('cells', () => {
  const cell = (over: Partial<Cell> = {}): Cell => ({ value: null, entered: false, onTrack: null, ...over });
  it('read as the number, "n of m" for a roll-up still missing some, or nothing', () => {
    expect(cellText(m(), cell({ value: 12, entered: true }))).toBe('12');
    expect(cellText(m(), cell({ value: 0, entered: true }))).toBe('0');
    expect(cellText(m(), cell({ reported: { have: 1, total: 2 } }))).toBe('1 of 2');
    expect(cellText(m(), cell({ reported: { have: 0, total: 2 } }))).toBe('');
    expect(cellText(m(), cell())).toBe('');
    expect(cellText(m(), undefined)).toBe('');
  });

  it('are on track, off track, or neither', () => {
    expect(cellState(cell({ onTrack: true }))).toBe('on');
    expect(cellState(cell({ onTrack: false }))).toBe('off');
    expect(cellState(cell())).toBe('none');
    expect(cellState(undefined)).toBe('none');
  });
});

describe('pulledNote', () => {
  const cell = (pulled: Cell['pulled']): Cell => ({ value: 1, entered: false, onTrack: null, pulled });
  it('says nothing for a typed or settled week, and explains an open, missing or provisional one', () => {
    expect(pulledNote(undefined)).toBe('');
    expect(pulledNote({ value: 1, entered: true, onTrack: null })).toBe('');
    expect(pulledNote(cell({ value: 1, state: 'ok', provisional: false }))).toBe('');
    expect(pulledNote(cell({ value: 1, state: 'partial', provisional: false }))).toContain('not over');
    expect(pulledNote(cell({ value: null, state: 'missing', provisional: false }))).toContain('no number');
    expect(pulledNote(cell({ value: 1, state: 'ok', provisional: true }))).toContain('late entries');
  });
});
