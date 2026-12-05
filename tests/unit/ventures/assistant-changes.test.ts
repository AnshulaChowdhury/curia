import { describe, it, expect } from 'vitest';
import { readChanges, describe as view, mergeVision, openChoices, MAX_CHANGES } from '../../../src/ventures/assistant/proposal-store.js';
import { emptyVision } from '../../../src/ventures/vision-content.js';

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
    expect(MAX_CHANGES).toBe(60);
    expect(() => readChanges([])).toThrow(/at least one/);
    expect(() => readChanges(Array.from({ length: MAX_CHANGES + 1 }, () => ({ kind: 'todo' })))).toThrow(/at most/);
    expect(() => readChanges(['x'])).toThrow(/must be an object/);
    expect(() => readChanges([{ kind: 'adopt-vision' }])).toThrow(/kind must be one of/);
  });
  it('describes each kind in a line for the card, keyed by its place in the list', () => {
    expect(view({ kind: 'issue', fields: { title: 'Late', horizon: 'short_term' } }, 0)).toEqual({ key: '0', kind: 'issue', title: 'Late', detail: 'short term', editable: { title: 'Late', horizon: 'short_term' } });
    expect(view({ kind: 'todo', fields: { title: 'Call', owner: 'curia' } }, 3).detail).toBe('curia, due in a week');
  });
});

describe('a vision change', () => {
  it('needs content, fills empty fields unless told to replace named sections, and comes once', () => {
    expect(() => readChanges([{ kind: 'vision' }])).toThrow(/needs its content/);
    const [fill] = readChanges([{ kind: 'vision', content: { coreFocus: { purpose: 'Coffee for all' } } }]);
    expect(fill!.fields['mode']).toBe('fill_empty');
    expect(() => readChanges([{ kind: 'vision', content: {}, mode: 'replace_sections' }])).toThrow(/needs sections/);
    expect(() => readChanges([{ kind: 'vision', content: {}, mode: 'replace_sections', sections: ['nonsense'] }])).toThrow(/needs sections/);
    expect(() => readChanges([{ kind: 'vision', content: {}, mode: 'adopt' }])).toThrow(/mode must be/);
    expect(() => readChanges([{ kind: 'vision', content: {} }, { kind: 'vision', content: {} }])).toThrow(/one vision change/);
  });

  it('fills only what the draft leaves empty, or replaces only the sections named', () => {
    const base = { ...emptyVision(), coreFocus: { purpose: 'Ours', niche: '' }, coreValues: [{ id: 'v', name: 'Care', description: '' }] };
    const proposed = { coreFocus: { purpose: 'Theirs', niche: 'Specialty' }, coreValues: [{ name: 'Speed', description: '' }], oneYear: { revenue: '$2.4M' } };
    const filled = mergeVision(base, proposed, 'fill_empty') as unknown as typeof base;
    expect(filled.coreFocus).toEqual({ purpose: 'Ours', niche: 'Specialty' });
    expect(filled.coreValues).toEqual([{ id: 'v', name: 'Care', description: '' }]);
    expect(filled.oneYear.revenue).toBe('$2.4M');
    const replaced = mergeVision(base, proposed, 'replace_sections', ['coreFocus']) as unknown as typeof base;
    expect(replaced.coreFocus).toEqual({ purpose: 'Theirs', niche: 'Specialty' });
    expect(replaced.oneYear.revenue).toBe('');
    expect(base.coreFocus.purpose).toBe('Ours');
  });

  it('says on the card which sections it fills and that it is never adopted', () => {
    const [c] = readChanges([{ kind: 'vision', content: { coreFocus: { purpose: 'x' }, oneYear: { revenue: '1' } }, source: 'plan.pdf p.2' }]);
    expect(view(c!, 0)).toMatchObject({ title: 'Vision draft', detail: 'core focus, 1-year plan; fills empty fields of the draft, never adopted', source: 'plan.pdf p.2' });
  });
});

describe('a proposal made from attached files', () => {
  it('needs a source for every figure, and says how a weekly target was worked out', () => {
    const measurable = { kind: 'measurable', name: 'Revenue', unit: 'currency', currency: 'USD', owner: 'owner', target: 46000 };
    expect(() => readChanges([measurable], true)).toThrow(/target is a figure from the files; give its source/);
    expect(readChanges([measurable], false)).toHaveLength(1);
    expect(readChanges([{ ...measurable, source: 'pro-forma.xlsx P&L!F14' }], true)[0]!.source).toBe('pro-forma.xlsx P&L!F14');
    expect(() => readChanges([{ kind: 'vision', content: { oneYear: { revenue: '$2.4M' } } }], true)).toThrow(/oneYear.revenue is a figure/);
    expect(() => readChanges([{ ...measurable, source: 's', period: 'monthly' }], true)).toThrow(/derived/);
    const [weekly] = readChanges([{ ...measurable, source: 's', period: 'monthly', derived: 'monthly 200000 / 4.33' }], true);
    expect(weekly).toMatchObject({ period: 'monthly', derived: 'monthly 200000 / 4.33' });
    expect(() => readChanges([{ kind: 'goal', title: 'a', owner: 'owner', targetDate: '2027-12-31', period: 'monthly' }])).toThrow(/period is for a measurable/);
  });

  it('holds a disagreement as choices with no value, never both', () => {
    const choices = { target: [{ value: 3000000, source: 'plan.pdf p.12' }, { value: 2400000, source: 'pro-forma.xlsx P&L!F14' }] };
    const base = { kind: 'measurable', name: 'Revenue', unit: 'currency', currency: 'USD', owner: 'owner', source: 'both files' };
    const [c] = readChanges([{ ...base, choices }], true);
    expect(c!.choices).toEqual(choices);
    expect(c!.fields['target']).toBeUndefined();
    expect(openChoices([c!])).toBe(1);
    expect(view(c!, 0).choices).toEqual([{ field: 'target', options: choices.target }]);
    expect(() => readChanges([{ ...base, target: 2400000, choices }], true)).toThrow(/must not also have a value/);
    expect(() => readChanges([{ ...base, choices: { target: [choices.target[0]] } }])).toThrow(/2 to 4 options/);
    expect(() => readChanges([{ ...base, choices: { target: [{ value: 1 }, { value: 2, source: 's' }] } }])).toThrow(/needs its source/);
    expect(() => readChanges([{ ...base, choices: { name: choices.target } }])).toThrow(/cannot hold a choice about "name"/);
  });

  it('holds a disagreement inside the vision by its field', () => {
    const [c] = readChanges([{
      kind: 'vision', source: 'plan.pdf',
      content: { oneYear: { byDate: '2027-12-31' } },
      choices: { 'oneYear.revenue': [{ value: '$3M', source: 'plan.pdf p.12' }, { value: '$2.4M', source: 'pro-forma.xlsx P&L!F14' }] },
    }], true);
    expect(openChoices([c!])).toBe(1);
    expect(view(c!, 0).detail).toContain('1-year plan');
    expect(() => readChanges([{ kind: 'vision', source: 's', content: { oneYear: { revenue: '$3M' } }, choices: { 'oneYear.revenue': c!.choices!['oneYear.revenue'] } }])).toThrow(/must not also have a value/);
  });
});

describe('a pro forma change', () => {
  const assumptions = { startMonth: '2027-01', years: 3, revenue: [{ name: 'Coffee', unitsPerMonth: 1000, unitPrice: 5 }] };
  it('is checked with the store\'s own rules when proposed, and comes once', () => {
    expect(readChanges([{ kind: 'pro_forma', assumptions }])[0]).toMatchObject({ kind: 'pro_forma', fields: { assumptions, targets: [] } });
    expect(() => readChanges([{ kind: 'pro_forma', assumptions: { ...assumptions, years: 4 } }])).toThrow(/3 or 5 years/);
    expect(() => readChanges([{ kind: 'pro_forma', assumptions, targets: [{ metric: 'revenue', year: 1, value: 1 }] }])).toThrow(/needs its source/);
    expect(() => readChanges([{ kind: 'pro_forma', assumptions }, { kind: 'pro_forma', assumptions }])).toThrow(/one pro forma at a time/);
  });
  it('carries the check of the model against the uploaded totals on the card', () => {
    const [c] = readChanges([{ kind: 'pro_forma', assumptions, targets: [
      { metric: 'revenue', year: 1, value: 60000, source: 'model.xlsx P&L!C5' },
      { metric: 'revenue', year: 2, value: 80000, source: 'model.xlsx P&L!D5' },
    ] }]);
    const card = view(c!, 0);
    expect(card).toMatchObject({ kind: 'pro_forma', title: 'Pro forma draft', detail: expect.stringContaining('lands as a draft, never adopted') });
    expect(card.calibration).toMatchObject({ matched: 1, off: 1, results: [{ matches: true }, { matches: false, diffPct: -25 }] });
  });
});
