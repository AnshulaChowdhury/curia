import { describe, it, expect } from 'vitest';
import { isMonday, mondayOf, shiftWeeks, sundayOf, weeksEndingAt } from '../../../src/ventures/weeks.js';
import { meetsTarget } from '../../../src/ventures/scorecard-store.js';

describe('weeks', () => {
  it('names a week by its Monday, whichever day of it is given', () => {
    expect(mondayOf('2031-04-07')).toBe('2031-04-07'); // a Monday
    expect(mondayOf('2031-04-08')).toBe('2031-04-07');
    expect(mondayOf('2031-04-13')).toBe('2031-04-07'); // the Sunday
    expect(mondayOf('2031-04-14')).toBe('2031-04-14');
  });

  it('crosses months and years, and a leap day', () => {
    expect(mondayOf('2031-01-01')).toBe('2030-12-30');
    expect(mondayOf('2028-03-01')).toBe('2028-02-28');
    expect(shiftWeeks('2030-12-30', 1)).toBe('2031-01-06');
    expect(shiftWeeks('2031-01-06', -2)).toBe('2030-12-23');
    expect(sundayOf('2030-12-30')).toBe('2031-01-05');
  });

  it('knows a Monday when it sees one, and a date that is not real', () => {
    expect(isMonday('2031-04-07')).toBe(true);
    expect(isMonday('2031-04-08')).toBe(false);
    expect(isMonday('2031-02-30')).toBe(false);
    expect(isMonday('Monday')).toBe(false);
    expect(() => mondayOf('2031-02-30')).toThrow(RangeError);
  });

  it('lists the weeks ending with a given one, oldest first', () => {
    expect(weeksEndingAt('2031-04-07', 3)).toEqual(['2031-03-24', '2031-03-31', '2031-04-07']);
    expect(weeksEndingAt('2031-04-07', 1)).toEqual(['2031-04-07']);
    expect(weeksEndingAt('2031-04-07', 13)).toHaveLength(13);
  });
});

describe('meetsTarget', () => {
  it('compares a number with its target in the direction that is good, and is silent without a number or a target', () => {
    expect(meetsTarget(10, 'at_least', 10, null)).toBe(true);
    expect(meetsTarget(9.99, 'at_least', 10, null)).toBe(false);
    expect(meetsTarget(5, 'at_most', 5, null)).toBe(true);
    expect(meetsTarget(5.01, 'at_most', 5, null)).toBe(false);
    expect(meetsTarget(7, 'between', 5, 10)).toBe(true);
    expect(meetsTarget(11, 'between', 5, 10)).toBe(false);
    expect(meetsTarget(4, 'between', 5, 10)).toBe(false);
    expect(meetsTarget(0, 'at_least', 10, null)).toBe(false); // zero is a number
    expect(meetsTarget(null, 'at_least', 10, null)).toBeNull();
    expect(meetsTarget(3, 'at_least', null, null)).toBeNull();
  });
});
