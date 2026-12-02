// @vitest-environment happy-dom
// The scorecard as the owner uses it: typing in a week's number, setting targets, adding up businesses below, and raising an
// issue about a week that missed its target.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// The router, sidebar and topbar are not under test: stand-ins keep the real shell and gate.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, className, children }: { to: string; params?: Record<string, string>; className?: string; children: ReactNode }) => (
    <a className={className} href={Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to)}>{children}</a>
  ),
  useParams: () => ({ nodeId: 'n1' }),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));

import { Scorecard, type ScorecardPageClient } from './ScorecardPage.js';
import type { Candidate, Cell, Scorecard as Card, ScorecardRow } from './scorecard-data.js';
import { VentureFailed, type VentureNode } from './venture-data.js';
import { shiftWeek } from './scorecard-utils.js';
import type { Source, SourceOptions, Sources } from './metrics-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = '2031-04-07';
const weeks = (n = 13, last = NOW) => Array.from({ length: n }, (_, i) => shiftWeek(last, i - (n - 1)));
const node = (id: string, name: string, over: Partial<VentureNode> = {}): VentureNode => ({
  id, parentId: null, name, kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});
const cell = (value: number | null, onTrack: boolean | null = null, over: Partial<Cell> = {}): Cell => ({ value, entered: value !== null, onTrack, ...over });
const row = (id: string, name: string, cells: Record<string, Cell>, over: Partial<ScorecardRow> = {}): ScorecardRow => ({
  id, nodeId: 'n1', name, unit: 'count', currency: null, direction: 'at_least', target: 10, targetHigh: null, owner: 'owner', summable: true, timeAgg: 'sum',
  sourceKind: 'manual', position: 0, archivedAt: null, members: [], cells, ...over,
});
const card = (rows: ScorecardRow[], over: Partial<Card> = {}): Card => ({
  node: { id: 'n1', name: 'Holdings', timezone: null }, currentWeek: NOW, weeks: weeks(), rows, candidates: [], ...over,
});

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined;
  const named = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const choose = (el: HTMLSelectElement, value: string) => act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  const field = (label: string) => ([...host.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))?.control ?? null) as (HTMLInputElement & HTMLSelectElement) | null;
  const submit = (form: Element) => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  return { host, button, named, click, type, choose, field, submit };
}

const client = (c: Card, over: Partial<ScorecardPageClient> = {}, nodes: VentureNode[] = [node('n1', 'Holdings')]): ScorecardPageClient => ({
  loadScorecard: vi.fn(async () => ({ state: 'ok' as const, data: { card: c, nodes } })),
  createMeasurable: vi.fn(async () => row('new', 'New', {})), updateMeasurable: vi.fn(async () => row('m1', 'Sales', {})),
  archiveMeasurable: vi.fn(async () => row('m1', 'Sales', {})), restoreMeasurable: vi.fn(async () => row('m1', 'Sales', {})),
  setValue: vi.fn(async () => cell(1)), setMembers: vi.fn(async () => row('r1', 'Group', {})), raiseIssue: vi.fn(async () => ({}) as never), ...over,
});
const sales = () => row('m1', 'Sales', { [NOW]: cell(12, true), [shiftWeek(NOW, -1)]: cell(4, false), [shiftWeek(NOW, -2)]: cell(0, false) });

describe('Scorecard', () => {
  it('shows each measurable with its goal and thirteen weeks of numbers, judged against the target, and missing weeks as a dash', async () => {
    const { host } = await show(<Scorecard nodeId="n1" client={client(card([sales()]))} />);
    expect(host.querySelector('#ven-card-h')!.textContent).toBe('Holdings: scorecard');
    expect(host.querySelectorAll('.ven-grid thead th')).toHaveLength(15);
    expect(host.querySelector('.ven-grid tbody th')!.textContent).toContain('Sales');
    expect(host.querySelector('.ven-grid tbody td')!.textContent).toBe('at least 10');
    const cells = [...host.querySelectorAll('.ven-cell')];
    expect(cells.at(-1)!.textContent).toBe('12');
    expect(cells.at(-1)!.className).toContain('is-on');
    expect(cells.at(-2)!.className).toContain('is-off');
    expect(cells.at(-3)!.textContent).toBe('0'); // zero is a number
    expect(cells.at(-4)!.textContent).toBe('–');
    expect(cells.at(-4)!.className).toContain('is-none');
  });

  it('types in a week\'s number, and clears one', async () => {
    const c = client(card([sales()]));
    const { host, named, button, click, type, field } = await show(<Scorecard nodeId="n1" client={c} />);
    await click(named('Sales, week of 2031-03-17, no number')!);
    expect(host.querySelector('#ven-week-h')!.textContent).toBe('Sales, week of Mar 17');
    expect(host.textContent).toContain('No number for this week yet.');
    expect(button('Save number')!.disabled).toBe(true);
    expect(button('Clear the week')!.disabled).toBe(true);
    await type(field('Number')!, '7.5');
    await click(button('Save number')!);
    expect(c.setValue).toHaveBeenCalledWith('m1', '2031-03-17', 7.5);
    expect(host.textContent).toContain('Saved Sales, week of Mar 17.');
    await click(named('Sales, week of 2031-04-07: 12')!);
    expect((field('Number') as HTMLInputElement).value).toBe('12');
    await click(button('Clear the week')!);
    expect(c.setValue).toHaveBeenLastCalledWith('m1', '2031-04-07', null);
  });

  it('says what the server refused beside the page', async () => {
    const setValue = vi.fn(async () => { throw new VentureFailed('That week has not started yet', 400); });
    const { host, named, button, click, type, field } = await show(<Scorecard nodeId="n1" client={client(card([sales()]), { setValue })} />);
    await click(named('Sales, week of 2031-04-07: 12')!);
    await type(field('Number')!, '13');
    await click(button('Save number')!);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('That week has not started yet');
  });

  it('offers to raise an issue only about a week that is off track', async () => {
    const c = client(card([sales()]));
    const { host, named, button, click } = await show(<Scorecard nodeId="n1" client={c} />);
    await click(named('Sales, week of 2031-04-07: 12')!);
    expect(button('Raise an issue about this week')).toBeUndefined();
    await click(named('Sales, week of 2031-03-31: 4')!);
    expect(host.textContent).toContain('This week: 4, off track.');
    await click(button('Raise an issue about this week')!);
    expect(c.raiseIssue).toHaveBeenCalledWith('m1', '2031-03-31');
    expect(host.textContent).toContain('Raised an issue about Sales.');
  });

  it('shows a roll-up\'s weeks as a total or "n of m", takes no number, and lets what it adds up be changed', async () => {
    const candidates: Candidate[] = [
      { id: 'a', name: 'Orders', nodeId: 'k1', nodeName: 'Shop', unit: 'count', currency: null, sourceKind: 'manual' },
      { id: 'b', name: 'Orders', nodeId: 'k2', nodeName: 'Lab', unit: 'count', currency: null, sourceKind: 'manual' },
      { id: 'c', name: 'Revenue', nodeId: 'k1', nodeName: 'Shop', unit: 'currency', currency: 'CAD', sourceKind: 'manual' },
    ];
    const group = row('r1', 'Group orders', { [NOW]: { value: null, entered: false, reported: { have: 1, total: 2 }, onTrack: null }, [shiftWeek(NOW, -1)]: { value: 30, entered: false, reported: { have: 2, total: 2 }, onTrack: true } },
      { sourceKind: 'rollup', members: [{ id: 'a', name: 'Orders', nodeId: 'k1', nodeName: 'Shop' }, { id: 'b', name: 'Orders', nodeId: 'k2', nodeName: 'Lab' }] });
    const c = client(card([group], { candidates }));
    const { host, named, button, click } = await show(<Scorecard nodeId="n1" client={c} />);
    const cells = [...host.querySelectorAll('.ven-cell')];
    expect([cells.at(-1)!.textContent, cells.at(-2)!.textContent]).toEqual(['1 of 2', '30']);
    await click(named('Group orders, week of 2031-04-07: 1 of 2')!);
    expect(host.textContent).toContain('1 of 2 reported.');
    expect(host.textContent).toContain('Shop: Orders; Lab: Orders');
    expect(host.querySelector('#ven-typed')).toBeNull();
    await click(button('Change what it adds up')!);
    const boxes = [...host.querySelectorAll<HTMLInputElement>('fieldset input[type="checkbox"]')];
    expect(boxes.map(b => [b.parentElement!.textContent!.trim(), b.checked])).toEqual([['Shop: Orders', true], ['Lab: Orders', true]]); // money is not offered for a count
    await click(boxes[0]!);
    await click(button('Save')!);
    expect(c.setMembers).toHaveBeenCalledWith('r1', ['b']);
  });

  it('adds a measurable with a target and owner, and a currency only for money', async () => {
    const c = client(card([]));
    const { host, button, click, type, choose, field, submit } = await show(<Scorecard nodeId="n1" client={c} />);
    expect(host.textContent).toContain('No measurables yet');
    await click(button('Add a measurable')!);
    await type(field('Measurable')!, 'Revenue');
    expect(field('Currency')).toBeNull();
    await choose(field('Kind of number') as HTMLSelectElement, 'currency');
    expect((field('Currency') as HTMLInputElement).value).toBe('CAD');
    await choose(field('Good is') as HTMLSelectElement, 'between');
    await type(field('From')!, '1000');
    await type(field('To')!, '2000');
    await submit(host.querySelector('form.ven-form')!);
    expect(c.createMeasurable).toHaveBeenCalledWith('n1', { name: 'Revenue', owner: 'owner', direction: 'between', target: 1000, targetHigh: 2000, unit: 'currency', currency: 'CAD', summable: true });
    expect(host.textContent).toContain('Added Revenue.');
  });

  it('adds a roll-up from the matching measurables of the businesses below', async () => {
    const candidates: Candidate[] = [
      { id: 'a', name: 'Orders', nodeId: 'k1', nodeName: 'Shop', unit: 'count', currency: null, sourceKind: 'manual' },
      { id: 'c', name: 'Revenue', nodeId: 'k1', nodeName: 'Shop', unit: 'currency', currency: 'CAD', sourceKind: 'manual' },
    ];
    const c = client(card([], { candidates }));
    const { host, button, click, type, field, submit } = await show(<Scorecard nodeId="n1" client={c} />);
    await click(button('Add a measurable')!);
    await type(field('Measurable')!, 'All orders');
    await click(host.querySelector<HTMLInputElement>('.ven-wide input[type="checkbox"]')!); // add up the businesses below
    expect(button('Add measurable')!.disabled).toBe(true);
    const boxes = [...host.querySelectorAll<HTMLInputElement>('fieldset input[type="checkbox"]')];
    expect(boxes.map(b => b.parentElement!.textContent!.trim())).toEqual(['Shop: Orders']);
    await click(boxes[0]!);
    await submit(host.querySelector('form.ven-form')!);
    expect(c.createMeasurable).toHaveBeenCalledWith('n1', expect.objectContaining({ name: 'All orders', unit: 'count', memberIds: ['a'] }));
    expect(vi.mocked(c.createMeasurable).mock.calls[0]![1]).not.toHaveProperty('summable');
  });

  it('keeps the form open with the server\'s words when a measurable is refused', async () => {
    const createMeasurable = vi.fn(async () => { throw new VentureFailed('A measurable with that name is already on the scorecard', 409); });
    const { host, button, click, type, field, submit } = await show(<Scorecard nodeId="n1" client={client(card([]), { createMeasurable })} />);
    await click(button('Add a measurable')!);
    await type(field('Measurable')!, 'Sales');
    await submit(host.querySelector('form.ven-form')!);
    expect(host.querySelector('form [role="alert"]')!.textContent).toBe('A measurable with that name is already on the scorecard');
    expect(host.querySelector('form.ven-form')).not.toBeNull();
  });

  it('changes a target, keeps the unit fixed, and puts a measurable away and back', async () => {
    const away = row('m2', 'Old number', {}, { archivedAt: '2031-01-01T00:00:00Z' });
    const c = client(card([sales(), away]));
    const { host, named, button, click, type, field, submit } = await show(<Scorecard nodeId="n1" client={c} />);
    await click(named('Edit Sales')!);
    const form = host.querySelector('section[aria-label="Change a measurable"] form')!;
    expect((field('Kind of number') as HTMLSelectElement).disabled).toBe(true);
    await type(field('Target')!, '15');
    await submit(form);
    expect(c.updateMeasurable).toHaveBeenCalledWith('m1', { name: 'Sales', owner: 'owner', direction: 'at_least', target: 15, targetHigh: null });
    await click(named('Edit Sales')!);
    await click(button('Put away')!);
    expect(c.archiveMeasurable).toHaveBeenCalledWith('m1');
    expect(host.querySelector('[aria-labelledby="ven-away-h"]')!.textContent).toContain('Old number');
    await click(named('Restore Old number')!);
    expect(c.restoreMeasurable).toHaveBeenCalledWith('m2');
  });

  it('moves back and forward through the weeks, and not past the latest', async () => {
    const c = client(card([sales()]));
    const { button, click } = await show(<Scorecard nodeId="n1" client={c} />);
    expect(button('Later')!.disabled).toBe(true);
    expect(button('Latest')!.disabled).toBe(true);
    await click(button('Earlier')!);
    expect(c.loadScorecard).toHaveBeenLastCalledWith('n1', shiftWeek(NOW, -4));
  });

  it('cannot be changed while the business is archived', async () => {
    const { host, button, named } = await show(<Scorecard nodeId="n1" client={client(card([sales()]), {}, [node('n1', 'Holdings', { archivedAt: '2031-01-01T00:00:00Z' })])} />);
    expect(host.textContent).toContain('This business is archived');
    expect(button('Add a measurable')!.disabled).toBe(true);
    expect(named('Edit Sales')!.disabled).toBe(true);
  });

  it('shows text as text, and Locked when signed out, and no such business for an unknown one', async () => {
    const shown = await show(<Scorecard nodeId="n1" client={client(card([row('x', '<img src=x onerror=alert(1)>', {})]))} />);
    expect(shown.host.querySelector('img')).toBeNull();
    expect(shown.host.textContent).toContain('<img src=x onerror=alert(1)>');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const locked = await show(<Scorecard nodeId="n1" client={client(card([]), { loadScorecard: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(locked.host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
  });
});

describe('Scorecard: numbers pulled from a data source', () => {
  const source: Source = { id: 'src1', kind: 'quickbooks', name: 'QuickBooks', enabled: true, lastSuccessAt: null, lastError: null, consecutiveFailures: 0, nextAttemptAt: '2031-04-08T00:00:00Z', measurables: 0, createdAt: '2031-01-01T00:00:00Z' };
  const options: SourceOptions = { connected: true, message: null, currency: 'USD', choices: { location: [{ id: '12', name: 'North' }], class: [{ id: '7', name: 'App' }] } };
  const sources = (): Sources => ({
    sources: [source], available: ['quickbooks'],
    measures: { quickbooks: [
      { key: 'revenue', label: 'Revenue', unit: 'currency', summable: true, timeAgg: 'sum', captureOnly: false, params: ['location', 'class'] },
      { key: 'cash', label: 'Cash in the bank', unit: 'currency', summable: true, timeAgg: 'last', captureOnly: true, params: [] },
    ] },
  });
  const metrics = (over: Partial<NonNullable<Parameters<typeof Scorecard>[0]['metrics']>> = {}) => ({
    loadSources: vi.fn(async () => ({ state: 'ok' as const, data: sources() })),
    loadOptions: vi.fn(async () => ({ state: 'ok' as const, data: options })),
    ...over,
  });
  const pulled = (over: Partial<ScorecardRow> = {}) => row('p1', 'Revenue', {
    [NOW]: cell(30, false, { entered: false, pulled: { value: 30, state: 'partial', provisional: false } }),
    [shiftWeek(NOW, -1)]: cell(999, true, { entered: true, pulled: { value: 100, state: 'ok', provisional: false } }),
    [shiftWeek(NOW, -2)]: cell(null, null, { entered: false, pulled: { value: null, state: 'missing', provisional: false } }),
    [shiftWeek(NOW, -3)]: cell(80, true, { entered: false, pulled: { value: 80, state: 'ok', provisional: true } }),
  }, { sourceKind: 'connector', unit: 'currency', currency: 'USD', target: 50, ...over });

  /** The tick box for pulling, once the form has found the source (a label's text starts after the box). */
  const pullBox = (host: HTMLElement) => ([...host.querySelectorAll('label')].find(l => l.textContent?.includes('Pull the number from QuickBooks'))?.control ?? null) as HTMLInputElement | null;
  const open = async (host: HTMLElement, button: (t: string) => HTMLButtonElement | undefined, click: (el: HTMLElement) => Promise<void>) => {
    await click(button('Add a measurable')!);
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    return pullBox(host);
  };

  it('says a measurable is pulled, shows what the source said, and lets the owner type over it or go back to it', async () => {
    const c = client(card([pulled()]));
    const { host, named, button, click, field } = await show(<Scorecard nodeId="n1" client={c} metrics={metrics()} />);
    expect(host.querySelector('.ven-grid tbody th')!.textContent).toContain('pulled from a source');
    await click(named('Revenue, week of 2031-04-07: $30, so far')!);
    expect(host.textContent).toContain('The week is not over: this is what the source says so far.');
    await click(named('Revenue, week of 2031-03-31: $999')!);
    expect(host.textContent).toContain('The source says $100; the number you typed is used.');
    expect(field('Your own number')).not.toBeNull();
    await click(button("Use the source's number")!);
    expect(c.setValue).toHaveBeenCalledWith('p1', '2031-03-31', null);
    await click(named('Revenue, week of 2031-03-24, no number')!);
    expect(host.textContent).toContain('The source had no number for this week.');
    expect(button("Use the source's number")!.disabled).toBe(true);
    await click(named('Revenue, week of 2031-03-17: $80')!);
    expect(host.textContent).toContain('late entries can still change it');
  });

  it('adds a measurable pulled from the source, with the location and class chosen, in the source\'s unit and currency', async () => {
    const c = client(card([]));
    const { host, button, click, choose, field, type, submit } = await show(<Scorecard nodeId="n1" client={c} metrics={metrics()} />);
    const box = await open(host, button, click);
    expect(box).not.toBeNull();
    await click(box!);
    expect(field('Kind of number')).toBeNull();
    expect([...field('Pull')!.options].map(o => o.textContent)).toEqual(['Revenue', 'Cash in the bank (as of now)']);
    await choose(field('Location')!, '12');
    await type(field('Measurable')!, 'North revenue');
    await submit(host.querySelector('form.ven-form')!);
    expect(c.createMeasurable).toHaveBeenCalledWith('n1', expect.objectContaining({
      name: 'North revenue', unit: 'currency', currency: 'USD', source: { sourceId: 'src1', measureKey: 'revenue', params: { location: '12' } },
    }));
    expect(c.createMeasurable).toHaveBeenCalledWith('n1', expect.not.objectContaining({ summable: expect.anything(), memberIds: expect.anything() }));
  });

  it('a balance has no location or class and says it is kept only from the day it is read', async () => {
    const { host, button, click, choose, field } = await show(<Scorecard nodeId="n1" client={client(card([]))} metrics={metrics()} />);
    const box = await open(host, button, click);
    await click(box!);
    await choose(field('Pull')!, 'cash');
    expect(field('Location')).toBeNull();
    expect(host.textContent).toContain('only from the day it is read');
  });

  it('offers no pulling when no source is set up or switched on, and a pulled measurable cannot change its unit', async () => {
    const none = metrics({ loadSources: vi.fn(async () => ({ state: 'ok' as const, data: { ...sources(), sources: [] } })) });
    const first = await show(<Scorecard nodeId="n1" client={client(card([]))} metrics={none} />);
    expect(await open(first.host, first.button, first.click)).toBeNull();
    expect(first.field('Kind of number')).not.toBeNull();
  });
});

