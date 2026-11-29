import { describe, it, expect } from 'vitest';
import { addDays, isDay, periodOf, todayIn } from '../../../src/expenses/periods.js';

describe('expense report periods', () => {
  it('makes calendar months and quarters, leap years and year ends included', () => {
    expect(periodOf('2032-02-29', 'monthly')).toEqual({ start: '2032-02-01', end: '2032-02-29' });
    expect(periodOf('2031-12-31', 'monthly')).toEqual({ start: '2031-12-01', end: '2031-12-31' });
    expect(periodOf('2031-01-01', 'quarterly')).toEqual({ start: '2031-01-01', end: '2031-03-31' });
    expect(periodOf('2031-12-15', 'quarterly')).toEqual({ start: '2031-10-01', end: '2031-12-31' });
  });

  it('starts weeks on Monday and counts two-week periods from a fixed Monday', () => {
    // 2026-11-30 is a Monday.
    expect(periodOf('2026-11-30', 'weekly')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
    expect(periodOf('2026-12-06', 'weekly')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
    expect(periodOf('2026-11-29', 'weekly')).toEqual({ start: '2026-11-23', end: '2026-11-29' });
    expect(periodOf('1969-12-31', 'weekly')).toEqual({ start: '1969-12-29', end: '1970-01-04' });
  });

  it.each(['weekly', 'biweekly', 'monthly', 'quarterly'] as const)('covers every day exactly once: %s', frequency => {
    let period = periodOf('2027-12-01', frequency);
    for (let day = period.start; day < '2029-02-01'; day = addDays(day, 1)) {
      if (day > period.end) {
        const next = periodOf(day, frequency);
        expect(next.start).toBe(addDays(period.end, 1));
        period = next;
      }
      expect(periodOf(day, frequency)).toEqual(period);
    }
  });

  it('accepts only real dates', () => {
    expect(isDay('2031-02-28')).toBe(true);
    for (const bad of ['2031-02-29', '2031-13-01', '2031-1-01', '01/02/2031', 20310101, null]) expect(isDay(bad), String(bad)).toBe(false);
  });

  it("takes today from the owner's time zone", () => {
    const lateEvening = new Date('2031-04-01T02:00:00Z');
    expect(todayIn('America/Toronto', lateEvening)).toBe('2031-03-31');
    expect(todayIn('UTC', lateEvening)).toBe('2031-04-01');
  });
});
