import { describe, it, expect } from 'vitest';
import { fiscalYearOf, isQuarterStart, lastDayOf, parseDay, quarterOf, shiftQuarter } from '../../../src/ventures/quarters.js';

describe('quarterOf', () => {
  it('counts calendar quarters when the fiscal year starts in January', () => {
    expect(quarterOf('2026-12-15', 1)).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(quarterOf('2027-01-01', 1)).toEqual({ start: '2027-01-01', end: '2027-03-31' });
    expect(quarterOf('2027-03-31', 1)).toEqual({ start: '2027-01-01', end: '2027-03-31' });
    expect(quarterOf('2028-02-29', 1)).toEqual({ start: '2028-01-01', end: '2028-03-31' });
  });

  it('counts from the month the fiscal year starts', () => {
    expect(quarterOf('2027-02-10', 4)).toEqual({ start: '2027-01-01', end: '2027-03-31' });
    expect(quarterOf('2026-05-01', 4)).toEqual({ start: '2026-04-01', end: '2026-06-30' });
    expect(quarterOf('2026-06-30', 4)).toEqual({ start: '2026-04-01', end: '2026-06-30' });
  });

  it('carries a quarter across the new year', () => {
    expect(quarterOf('2026-12-15', 11)).toEqual({ start: '2026-11-01', end: '2027-01-31' });
    expect(quarterOf('2027-01-20', 11)).toEqual({ start: '2026-11-01', end: '2027-01-31' });
    expect(quarterOf('2027-02-01', 11)).toEqual({ start: '2027-02-01', end: '2027-04-30' });
  });

  it('refuses a date that is not real', () => {
    expect(() => quarterOf('2027-02-30', 1)).toThrow(RangeError);
    expect(() => quarterOf('soon', 1)).toThrow(RangeError);
  });
});

describe('isQuarterStart', () => {
  it('is true only for the first day of one of the business\'s quarters', () => {
    expect(isQuarterStart('2026-10-01', 1)).toBe(true);
    expect(isQuarterStart('2026-11-01', 1)).toBe(false);
    expect(isQuarterStart('2026-10-02', 1)).toBe(false);
    expect(isQuarterStart('2026-11-01', 11)).toBe(true);
    expect(isQuarterStart('2026-12-01', 11)).toBe(false);
    expect(isQuarterStart('not a date', 1)).toBe(false);
  });
});

describe('shiftQuarter', () => {
  it('moves forward and back by whole quarters, across years', () => {
    expect(shiftQuarter('2026-10-01', 1, 1)).toEqual({ start: '2027-01-01', end: '2027-03-31' });
    expect(shiftQuarter('2026-10-01', -1, 1)).toEqual({ start: '2026-07-01', end: '2026-09-30' });
    expect(shiftQuarter('2027-01-01', -1, 1)).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(shiftQuarter('2026-11-01', 1, 11)).toEqual({ start: '2027-02-01', end: '2027-04-30' });
    expect(shiftQuarter('2026-10-01', 4, 1).start).toBe('2027-10-01');
  });
});

describe('parseDay and lastDayOf', () => {
  it('reads real dates only, and knows how long a month is', () => {
    expect(parseDay('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 });
    expect(parseDay('2027-02-29')).toBeNull();
    expect(parseDay('2027-13-01')).toBeNull();
    expect(lastDayOf(2027, 2)).toBe('2027-02-28');
    expect(lastDayOf(2028, 2)).toBe('2028-02-29');
    expect(lastDayOf(2027, 12)).toBe('2027-12-31');
  });
});

describe('fiscalYearOf', () => {
  it('runs from the month the year starts to the month before, across the new year when it does not start in January', () => {
    expect(fiscalYearOf('2026-12-15', 1)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
    expect(fiscalYearOf('2027-02-10', 4)).toEqual({ start: '2026-04-01', end: '2027-03-31' });
    expect(fiscalYearOf('2026-04-01', 4)).toEqual({ start: '2026-04-01', end: '2027-03-31' });
    expect(fiscalYearOf('2026-03-31', 4)).toEqual({ start: '2025-04-01', end: '2026-03-31' });
    expect(fiscalYearOf('2027-01-20', 11)).toEqual({ start: '2026-11-01', end: '2027-10-31' });
    expect(() => fiscalYearOf('soon', 1)).toThrow(RangeError);
  });
});
