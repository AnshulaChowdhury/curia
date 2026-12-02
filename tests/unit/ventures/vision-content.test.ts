import { describe, it, expect } from 'vitest';
import { cleanVision, emptyVision, visionIsBlank, MAX_CORE_VALUES, MAX_UNIQUES, SHORT_LIMIT, LONG_LIMIT, MAX_VISION_CHARACTERS } from '../../../src/ventures/vision-content.js';
import { VentureError } from '../../../src/ventures/venture-error.js';

const ID = '11111111-1111-4111-8111-111111111111';

describe('cleanVision', () => {
  it('turns an empty object into an empty vision, and an empty vision is blank', () => {
    expect(cleanVision({})).toEqual(emptyVision());
    expect(visionIsBlank(cleanVision({}))).toBe(true);
    expect(visionIsBlank(cleanVision({ coreFocus: { purpose: 'Serve small farms' } }))).toBe(false);
  });

  it('keeps the words, trims them, normalises line breaks and drops unknown fields', () => {
    const v = cleanVision({
      coreFocus: { purpose: '  Help growers\r\nwin  ', niche: 'Tools', extra: 'ignored' },
      tenYearTarget: { target: 'A thousand farms', byDate: '2036-12-31' },
      stranger: { a: 1 },
    });
    expect(v.coreFocus).toEqual({ purpose: 'Help growers\nwin', niche: 'Tools' });
    expect(v.tenYearTarget).toEqual({ target: 'A thousand farms', byDate: '2036-12-31' });
    expect(JSON.stringify(v)).not.toContain('stranger');
    expect(JSON.stringify(v)).not.toContain('ignored');
  });

  it('keeps a core value\'s id, gives a new one an id, and drops empty rows', () => {
    const v = cleanVision({ coreValues: [{ id: ID, name: 'Honesty', description: 'Say it plainly' }, { name: 'Craft' }, { name: '', description: '' }, { id: ID, name: 'Same id' }] });
    expect(v.coreValues.map(c => c.name)).toEqual(['Honesty', 'Craft', 'Same id']);
    expect(v.coreValues[0]!.id).toBe(ID);
    expect(new Set(v.coreValues.map(c => c.id)).size).toBe(3);
    expect(v.coreValues[1]!.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('refuses a core value with a description and no name', () => {
    expect(() => cleanVision({ coreValues: [{ name: '', description: 'Floating' }] })).toThrow('Every core value needs a name');
  });

  it('removes anything shaped like a secret', () => {
    const v = cleanVision({ marketing: { guarantee: 'Our bank password: Sup3r-Secret!9 stays private' } });
    expect(v.marketing.guarantee).toContain('[secret removed]');
    expect(JSON.stringify(v)).not.toContain('Sup3r');
  });

  it('refuses text that is too long, rather than cutting it', () => {
    expect(() => cleanVision({ oneYear: { revenue: 'x'.repeat(SHORT_LIMIT + 1) } })).toThrow(`at most ${SHORT_LIMIT} characters`);
    expect(() => cleanVision({ coreFocus: { purpose: 'x'.repeat(LONG_LIMIT + 1) } })).toThrow(`at most ${LONG_LIMIT} characters`);
    // Counted by character: 200 emoji are 400 UTF-16 units and still fit.
    expect(cleanVision({ oneYear: { revenue: '😀'.repeat(SHORT_LIMIT) } }).oneYear.revenue).toHaveLength(SHORT_LIMIT * 2);
  });

  it('refuses too many entries and a vision that is too long in all', () => {
    expect(() => cleanVision({ coreValues: Array.from({ length: MAX_CORE_VALUES + 1 }, (_, i) => ({ name: `v${i}` })) })).toThrow(`at most ${MAX_CORE_VALUES}`);
    expect(() => cleanVision({ marketing: { uniques: Array.from({ length: MAX_UNIQUES + 1 }, () => 'u') } })).toThrow(`at most ${MAX_UNIQUES}`);
    const big = 'x'.repeat(LONG_LIMIT);
    // Every field within its own limit, and still more than the vision as a whole may hold.
    expect(() => cleanVision({
      coreFocus: { purpose: big, niche: big },
      tenYearTarget: { target: big },
      marketing: { targetMarket: big, provenProcess: big },
      threeYear: { measurables: big },
      oneYear: { measurables: big },
      coreValues: Array.from({ length: MAX_CORE_VALUES }, (_, i) => ({ name: `v${i}`, description: 'd'.repeat(400) })),
    })).toThrow(`${MAX_VISION_CHARACTERS} characters in all`);
  });

  it('accepts only real dates written YYYY-MM-DD, or none', () => {
    expect(cleanVision({ threeYear: { byDate: '' } }).threeYear.byDate).toBe('');
    for (const bad of ['2036-02-30', '12/31/2036', '2036-1-1', 'soon']) {
      expect(() => cleanVision({ threeYear: { byDate: bad } }), bad).toThrow('YYYY-MM-DD');
    }
  });

  it('refuses the wrong kinds of value, naming what is wrong', () => {
    expect(() => cleanVision(null)).toThrow(VentureError);
    expect(() => cleanVision([])).toThrow('must be an object');
    expect(() => cleanVision({ coreFocus: 'text' })).toThrow('Core focus must be an object');
    expect(() => cleanVision({ coreFocus: { purpose: 5 } })).toThrow('Purpose must be text');
    expect(() => cleanVision({ coreValues: 'honesty' })).toThrow('must be a list');
  });
});
