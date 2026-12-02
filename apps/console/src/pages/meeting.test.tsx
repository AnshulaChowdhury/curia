// @vitest-environment happy-dom
// The weekly meeting as the owner holds it: starting, going through the parts with notes, changing things on the spot,
// closing with a rating, and looking back at a past one.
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

import { Meetings, type MeetingPageClient } from './MeetingPage.js';
import type { Meeting, MeetingKind, MeetingList, MeetingSnapshot, PlanningSnapshot } from './meeting-data.js';
import type { Scorecard as Card, ScorecardRow } from './scorecard-data.js';
import type { Issue } from './issues-data.js';
import type { PlanTask, Rock, Traction } from './traction-data.js';
import { VentureFailed, type VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = '2031-04-07';
const node = (over: Partial<VentureNode> = {}): VentureNode => ({
  id: 'n1', parentId: null, name: 'Shop', kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});
const snap = (over: Partial<MeetingSnapshot> = {}): MeetingSnapshot => ({
  week: '2031-03-31',
  scorecard: [{ name: 'Sales', unit: 'count', currency: null, direction: 'at_least', target: 10, targetHigh: null, value: 4, previous: 12, onTrack: false }],
  rocks: { quarterStart: '2031-01-01', items: [{ title: 'Open the store', owner: 'owner', status: 'on_track', isCompanyRock: true, tasksDone: 1, tasksTotal: 2 }] },
  todos: { done: 1, total: 2, rate: 50 }, issues: { solved: ['Late deliveries'], raised: 2, openShortTerm: 1, openLongTerm: 0 }, ...over,
});
const meeting = (over: Partial<Meeting> = {}): Meeting => ({
  id: 'm1', nodeId: 'n1', kind: 'weekly', status: 'open', heldOn: NOW, startedAt: '2031-04-07T14:00:00Z', closedAt: null, quarterStart: null, notes: {}, health: {}, rating: null, snapshot: null, ...over,
});
const closed = (id: string, heldOn: string, rating: number, notes: Meeting['notes'] = {}): Meeting =>
  meeting({ id, status: 'closed', heldOn, rating, notes, snapshot: snap(), closedAt: `${heldOn}T15:00:00Z` });
const task = (id: string, over: Partial<PlanTask> = {}): PlanTask => ({
  taskId: id, nodeId: 'n1', kind: 'todo', rockId: null, goalId: null, issueId: null, title: id, description: '', owner: 'owner', status: 'open', dueOn: '2031-04-05',
  createdAt: '2031-04-01T00:00:00Z', updatedAt: '2031-04-01T00:00:00Z', ...over,
});
const rock = (id: string, over: Partial<Rock> = {}): Rock => ({
  id, nodeId: 'n1', goalId: null, title: id, doneDefinition: '', owner: 'owner', isCompanyRock: false, quarterStart: '2031-04-01', dueOn: '2031-06-30', status: 'on_track', carriedFromId: null, position: 0, ...over,
});
const issue = (id: string, over: Partial<Issue> = {}): Issue => ({
  id, nodeId: 'n1', horizon: 'short_term', title: id, detail: '', rootCause: '', discussion: '', solution: '', rank: 0, status: 'open', raisedBy: 'owner', source: 'manual',
  sourceRef: null, solvedAt: null, createdAt: '2031-04-01T00:00:00Z', todos: [], ...over,
});
const sales: ScorecardRow = {
  id: 'ms', nodeId: 'n1', name: 'Sales', unit: 'count', currency: null, direction: 'at_least', target: 10, targetHigh: null, owner: 'owner', summable: true, timeAgg: 'sum',
  sourceKind: 'manual', position: 0, archivedAt: null, members: [],
  cells: { '2031-03-31': { value: 12, entered: true, onTrack: true }, [NOW]: { value: 4, entered: true, onTrack: false } },
};
const card = (): Card => ({ node: { id: 'n1', name: 'Shop', timezone: null }, currentWeek: NOW, weeks: ['2031-03-31', NOW], rows: [sales], candidates: [] });
const nextPlan = (): Traction => ({
  node: { id: 'n1', name: 'Shop', fiscalYearStartMonth: 1, timezone: null }, quarter: { start: '2031-07-01', end: '2031-09-30' }, goals: [], rocks: [rock('r9', { title: 'Fresh start', quarterStart: '2031-07-01', dueOn: '2031-09-30' })], tasks: [], below: [],
});
const plan = (): Traction => ({
  node: { id: 'n1', name: 'Shop', fiscalYearStartMonth: 1, timezone: null }, quarter: { start: '2031-04-01', end: '2031-06-30' }, goals: [],
  rocks: [rock('r1', { title: 'Open the store' })], tasks: [{ ...task('t-r1', { kind: 'rock_task' }), rockId: 'r1' }, { ...task('t-r2', { kind: 'rock_task', status: 'done' }), rockId: 'r1' }], below: [],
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
  const part = () => host.querySelector('#ven-part-h')?.textContent;
  return { host, button, named, click, type, choose, part };
}

/** A fake server that keeps the meeting state, so starting, saving and closing show up on the next read. */
function client(initial: MeetingList, over: Partial<MeetingPageClient> = {}, nodes: VentureNode[] = [node()]) {
  const state = { open: [...initial.open], recent: [...initial.recent] };
  const first = () => state.open[0]!;
  const c: MeetingPageClient = {
    loadMeetings: vi.fn(async () => ({ state: 'ok' as const, data: { open: [...state.open], recent: [...state.recent] } })),
    loadNodes: vi.fn(async () => ({ state: 'ok' as const, data: nodes })),
    startMeeting: vi.fn(async (_id: string, kind: MeetingKind = 'weekly') => { const m = meeting({ id: `new-${kind}`, kind, quarterStart: kind === 'weekly' ? null : '2031-04-01' }); state.open = [m, ...state.open]; return m; }),
    saveNotes: vi.fn(async (_id: string, notes, health) => {
      const m = first();
      const merged = { ...m.health, ...(health ?? {}) };
      for (const k of Object.keys(merged) as Array<keyof typeof merged>) if (merged[k] === null) delete merged[k];
      state.open = [{ ...m, notes: { ...m.notes, ...(notes ?? {}) }, health: merged as Meeting['health'] }, ...state.open.slice(1)];
      return state.open[0]!;
    }),
    closeMeeting: vi.fn(async (_id: string, rating: number) => { const m = { ...first(), status: 'closed' as const, rating, snapshot: snap() }; state.open = state.open.slice(1); state.recent = [m, ...state.recent]; return m; }),
    discardMeeting: vi.fn(async () => { state.open = state.open.slice(1); }),
    loadScorecard: vi.fn(async () => ({ state: 'ok' as const, data: { card: card(), nodes } })),
    loadTraction: vi.fn(async (_id: string, quarter?: string) => ({ state: 'ok' as const, data: { traction: quarter && quarter !== '2031-04-01' ? nextPlan() : plan(), nodes } })),
    loadVision: vi.fn(async () => ({ state: 'ok' as const, data: { nodes, vision: { current: null, draft: null, history: [] } } })),
    loadTodos: vi.fn(async () => ({ state: 'ok' as const, data: { todos: [task('Call the bank', { dueOn: '2031-04-03', status: 'done' }), task('Pay the invoice', { dueOn: '2031-04-05' })], nodes } })),
    loadIssues: vi.fn(async () => ({ state: 'ok' as const, data: { issues: [issue('Late deliveries'), issue('Hiring', { horizon: 'long_term' })], nodes } })),
    updateRock: vi.fn(async () => rock('x')), updateGoal: vi.fn(async () => ({}) as never), createRock: vi.fn(async () => rock('new')), createGoal: vi.fn(async () => ({}) as never),
    carryRock: vi.fn(async () => ({ rock: rock('carried'), movedTasks: 1 })), updateTask: vi.fn(async () => task('x')), createTodo: vi.fn(async () => task('new')),
    updateIssue: vi.fn(async () => issue('x')), createIssue: vi.fn(async () => issue('new')), ...over,
  };
  return c;
}

describe('Meetings', () => {
  it('offers to start one, and lists past meetings with what each saw, opening one to read its snapshot and notes', async () => {
    const c = client({ open: [], recent: [closed('p2', '2031-03-31', 9, { checkin: 'A big order', headlines: '<b>Customer wrote in</b>' }), closed('p1', '2031-03-24', 6)] });
    const { host, button, named, click } = await show(<Meetings nodeId="n1" client={c} />);
    expect(host.querySelector('#ven-meet-h')!.textContent).toBe('Shop: meetings');
    expect(button("Start this week's meeting")).toBeDefined();
    expect(host.querySelector('[aria-labelledby="ven-part-h"]')).toBeNull();
    expect(host.querySelector('[aria-labelledby="ven-past-h"]')!.textContent).toContain('Rated 9. 1 of 1 numbers off track, 1 of 1 rocks on track, 50% of to-dos done, 1 issue solved.');
    await click(named('View the meeting of Mar 31, 2031')!);
    const past = host.querySelector('.ven-past')!;
    expect(past.textContent).toContain('rated 9 out of 10');
    expect(past.textContent).toContain('Sales');
    expect(past.textContent).toContain('Open the store');
    expect(past.textContent).toContain('1 of 2 to-dos done (50%)');
    expect(past.textContent).toContain('Issues solved: Late deliveries');
    expect(past.textContent).toContain('A big order');
    expect(past.querySelector('b')).toBeNull(); // notes are text, never markup
    expect(past.textContent).toContain('<b>Customer wrote in</b>');
  });

  it('starts a meeting and shows the first part', async () => {
    const c = client({ open: [], recent: [] });
    const { host, button, click, part } = await show(<Meetings nodeId="n1" client={c} />);
    await click(button("Start this week's meeting")!);
    expect(c.startMeeting).toHaveBeenCalledWith('n1', 'weekly', undefined);
    expect(part()).toBe('1. Check-in');
    expect([...host.querySelectorAll('.ven-step-btn')].map(b => b.textContent)).toEqual(['1. Check-in', '2. Scorecard', '3. Rocks', '4. Headlines', '5. To-dos', '6. Issues', '7. Wrap-up']);
    expect(host.textContent).toContain('Start with the good news');
  });

  it('keeps notes when moving between parts, and starts the notes from what was saved', async () => {
    const c = client({ open: [meeting({ notes: { checkin: 'Saved earlier' } })], recent: [] });
    const { host, button, click, type, part } = await show(<Meetings nodeId="n1" client={c} />);
    const note = () => host.querySelector<HTMLTextAreaElement>('#ven-note')!;
    expect(note().value).toBe('Saved earlier');
    expect(button('Save notes')!.disabled).toBe(true);
    await type(note(), 'Saved earlier, and more');
    await click(button('Next')!);
    expect(c.saveNotes).toHaveBeenCalledWith('m1', { checkin: 'Saved earlier, and more' });
    expect(part()).toBe('2. Scorecard');
    await click(button('Next')!); // nothing changed here, so nothing is saved
    expect(c.saveNotes).toHaveBeenCalledTimes(1);
    await click(button('Back')!);
    await click(button('Back')!);
    expect(part()).toBe('1. Check-in');
    expect(note().value).toBe('Saved earlier, and more');
  });

  it('shows the scorecard with each number judged, and the rocks with their progress and a status to change', async () => {
    const c = client({ open: [meeting()], recent: [] });
    const { host, named, click, choose } = await show(<Meetings nodeId="n1" client={c} />);
    await click([...host.querySelectorAll('.ven-step-btn')][1] as HTMLElement);
    const cells = [...host.querySelectorAll('.ven-grid .ven-cell')];
    expect(cells.map(x => [x.textContent, x.className.includes('is-on'), x.className.includes('is-off')])).toEqual([['12', true, false], ['4', false, true]]);
    expect(host.textContent).toContain('at least 10');
    await click([...host.querySelectorAll('.ven-step-btn')][2] as HTMLElement);
    expect(host.textContent).toContain('Open the store');
    expect(host.textContent).toContain('1 of 2 tasks done');
    await choose(host.querySelector<HTMLSelectElement>('#mr-r1')!, 'off_track');
    expect(c.updateRock).toHaveBeenCalledWith('r1', { status: 'off_track' });
    void named;
  });

  it('counts last week\'s to-dos, and lets one be ticked or added', async () => {
    const c = client({ open: [meeting()], recent: [] });
    const { host, button, named, click, type, part } = await show(<Meetings nodeId="n1" client={c} />);
    await click([...host.querySelectorAll('.ven-step-btn')][4] as HTMLElement);
    expect(part()).toBe('5. To-dos');
    expect(host.textContent).toContain('1 of 2 to-dos due in the last seven days are done (50%).');
    await click(named('Mark Pay the invoice done')!);
    expect(c.updateTask).toHaveBeenCalledWith('Pay the invoice', { status: 'done' });
    await click(button('Add a to-do')!);
    await type(host.querySelector<HTMLInputElement>('.ven-task-form input[type="text"]')!, 'Send the report');
    await act(async () => { host.querySelector('.ven-task-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.createTodo).toHaveBeenCalledWith('n1', { title: 'Send the report', owner: 'owner', description: '' });
  });

  it('lists the open issues in order, solves one on the spot, and raises another', async () => {
    const c = client({ open: [meeting()], recent: [] });
    const { host, named, click, type } = await show(<Meetings nodeId="n1" client={c} />);
    await click([...host.querySelectorAll('.ven-step-btn')][5] as HTMLElement);
    expect([...host.querySelectorAll('.ven-rock-title')].map(n => n.textContent)).toEqual(['Late deliveries', 'Hiring']);
    expect([...host.querySelectorAll('.ven-rank')].map(n => n.textContent)).toEqual(['1', '2']);
    expect(host.querySelector('a[href="/projects/n1/issues"]')).not.toBeNull();
    await click(named('Mark Late deliveries solved')!);
    expect(c.updateIssue).toHaveBeenCalledWith('Late deliveries', { status: 'solved' });
    expect(host.textContent).toContain('Solved Late deliveries.');
    await type(host.querySelector<HTMLInputElement>('#ven-raise')!, 'Cash is tight');
    await act(async () => { host.querySelector('#ven-raise')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.createIssue).toHaveBeenCalledWith('n1', { title: 'Cash is tight' });
  });

  it('recaps the wrap-up, takes a rating, saves the last notes, and closes the meeting', async () => {
    const c = client({ open: [meeting()], recent: [] });
    const { host, button, click, type, choose, part } = await show(<Meetings nodeId="n1" client={c} />);
    await click([...host.querySelectorAll('.ven-step-btn')][6] as HTMLElement);
    expect(part()).toBe('7. Wrap-up');
    expect(host.textContent).toContain('New to-dos from this meeting: none.');
    expect(button('Next')).toBeUndefined();
    await type(host.querySelector<HTMLTextAreaElement>('#ven-note')!, 'Good week');
    await choose(host.querySelector<HTMLSelectElement>('#ven-rating')!, '9');
    await click(button('Close the meeting')!);
    expect(c.saveNotes).toHaveBeenCalledWith('m1', { wrapup: 'Good week' });
    expect(c.closeMeeting).toHaveBeenCalledWith('m1', 9);
    expect(host.querySelector('[aria-labelledby="ven-part-h"]')).toBeNull();
    expect(host.querySelector('[aria-labelledby="ven-past-h"]')!.textContent).toContain('Rated 9');
  });

  it('asks before throwing a meeting away', async () => {
    const c = client({ open: [meeting()], recent: [] });
    const { host, button, click } = await show(<Meetings nodeId="n1" client={c} />);
    await click(button('Throw away')!);
    expect(c.discardMeeting).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('not recorded');
    await click(button('Keep it')!);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await click(button('Throw away')!);
    await click(host.querySelector<HTMLButtonElement>('[role="alertdialog"] .btn-danger')!);
    expect(c.discardMeeting).toHaveBeenCalledWith('m1');
    expect(host.querySelector('[aria-labelledby="ven-part-h"]')).toBeNull();
  });

  it('says what the server refused, and cannot be held while the business is archived', async () => {
    const startMeeting = vi.fn(async () => { throw new VentureFailed('A meeting is already open', 409); });
    const failing = await show(<Meetings nodeId="n1" client={client({ open: [], recent: [] }, { startMeeting })} />);
    await failing.click(failing.button("Start this week's meeting")!);
    expect(failing.host.querySelector('[role="alert"]')!.textContent).toBe('A meeting is already open');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const archived = await show(<Meetings nodeId="n1" client={client({ open: [], recent: [] }, {}, [node({ archivedAt: '2031-01-01T00:00:00Z' })])} />);
    expect(archived.host.textContent).toContain('This business is archived');
    expect(archived.button("Start this week's meeting")!.disabled).toBe(true);
  });

  it('shows Locked when signed out, and no such business for an unknown one', async () => {
    const locked = await show(<Meetings nodeId="n1" client={client({ open: [], recent: [] }, { loadMeetings: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(locked.host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const unknown = await show(<Meetings nodeId="zzz" client={client({ open: [], recent: [] })} />);
    expect(unknown.host.querySelector('[role="alert"]')!.textContent).toContain('No such business');
  });
});

describe('Planning meetings', () => {
  const planning = (kind: MeetingKind = 'quarterly', over: Partial<Meeting> = {}) => meeting({ id: `p-${kind}`, kind, quarterStart: '2031-04-01', ...over });
  const parts = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('nav[aria-label="Parts of the meeting"] .ven-step-btn')];
  const step = (host: HTMLElement, n: number) => parts(host)[n]!;
  const planSnap = (): PlanningSnapshot => ({
    kind: 'annual', reviewed: { start: '2031-10-01', end: '2031-12-31' }, next: { start: '2032-01-01', end: '2032-03-31' },
    rocks: [{ title: 'Open the store', owner: 'owner', status: 'done', isCompanyRock: true, tasksDone: 2, tasksTotal: 2, carried: false }, { title: 'Hire', owner: 'curia', status: 'not_done', isCompanyRock: false, tasksDone: 0, tasksTotal: 1, carried: true }],
    nextRocks: [{ title: 'Hire', owner: 'curia', isCompanyRock: false, carried: true }],
    goals: { fiscalYear: { start: '2031-01-01', end: '2031-12-31' }, reviewed: [{ title: 'Reach profit', owner: 'owner', status: 'done', targetDate: '2031-12-31' }], next: [{ title: 'Double sales', owner: 'owner', targetDate: '2032-12-31' }] },
    scorecard: [], health: { vision: 4, people: 3, data: 5, issues: 2, process: 3, traction: 4 }, vision: { version: 3, adoptedAt: '2031-01-05T00:00:00Z', hasDraft: true },
    issues: { solved: [], raised: 1, openShortTerm: 1, openLongTerm: 0 },
  });

  it('starts quarterly or yearly planning, and the quarter reviewed can be last one', async () => {
    const c = client({ open: [], recent: [] });
    const { host, button, click } = await show(<Meetings nodeId="n1" client={c} />);
    await click(button('Start quarterly planning')!);
    expect(c.startMeeting).toHaveBeenLastCalledWith('n1', 'quarterly', undefined);
    expect(parts(host).map(b => b.textContent)).toEqual(['1. Check-in', '2. Review the quarter', '3. Health check', '4. Vision', '5. Next quarter', '6. Issues', '7. Wrap-up']);
    expect(button('Start quarterly planning')!.disabled).toBe(true);
    expect(button("Start this week's meeting")!.disabled).toBe(false);
    act(() => root?.unmount()); document.body.innerHTML = '';
    const again = client({ open: [], recent: [] });
    const second = await show(<Meetings nodeId="n1" client={again} />);
    await second.click(second.host.querySelector<HTMLInputElement>('.ven-actions input[type="checkbox"]')!);
    await second.click(second.button('Start yearly planning')!);
    expect(again.loadTraction).toHaveBeenCalledWith('n1');
    expect(again.startMeeting).toHaveBeenLastCalledWith('n1', 'annual', '2031-01-01');
    expect(parts(second.host)[1]!.textContent).toBe('2. Review the year');
  });

  it('reviews the quarter\'s rocks: change a status, carry one on, and see which were carried', async () => {
    const c = client({ open: [planning()], recent: [] });
    const { host, named, click, choose } = await show(<Meetings nodeId="n1" client={c} />);
    await click(step(host, 1));
    expect(host.querySelector('#ven-part-h')!.textContent).toBe('2. Review the quarter');
    expect(host.textContent).toContain('Rocks of the quarter (Apr 1, 2031 to Jun 30, 2031)');
    expect(host.textContent).toContain('1 of 2 tasks done');
    await choose(host.querySelector<HTMLSelectElement>('#rr-r1')!, 'done');
    expect(c.updateRock).toHaveBeenCalledWith('r1', { status: 'done' });
    await click(named('Carry Open the store on')!);
    expect(c.carryRock).toHaveBeenCalledWith('r1');
    expect(host.textContent).toContain('Carried on into the next quarter.');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const carried = client({ open: [planning()], recent: [] }, { loadTraction: vi.fn(async (_id: string, q?: string) => ({ state: 'ok' as const, data: { traction: q === '2031-07-01' ? { ...nextPlan(), rocks: [rock('r9', { title: 'Open the store', carriedFromId: 'r1', quarterStart: '2031-07-01' })] } : plan(), nodes: [node()] } })) });
    const after = await show(<Meetings nodeId="n1" client={carried} />);
    await after.click(step(after.host, 1));
    expect(after.named('Carry Open the store on')).toBeNull();
    expect(after.host.textContent).toContain('Carried on');
  });

  it('reviews the year\'s goals as well when it is a yearly meeting', async () => {
    const withGoal = (q?: string) => ({ ...(q === '2031-07-01' ? nextPlan() : plan()), goals: [{ id: 'g1', nodeId: 'n1', title: 'Reach profit', doneDefinition: '', owner: 'owner' as const, targetDate: '2031-12-31', status: 'open' as const, position: 0 }, { id: 'g2', nodeId: 'n1', title: 'Last year\'s', doneDefinition: '', owner: 'owner' as const, targetDate: '2030-12-31', status: 'open' as const, position: 1 }] });
    const c = client({ open: [planning('annual')], recent: [] }, { loadTraction: vi.fn(async (_id: string, q?: string) => ({ state: 'ok' as const, data: { traction: withGoal(q), nodes: [node()] } })) });
    const { host, click, choose } = await show(<Meetings nodeId="n1" client={c} />);
    await click(step(host, 1));
    expect(host.querySelector('#ven-part-h')!.textContent).toBe('2. Review the year');
    expect(host.textContent).toContain('Goals for the year (Jan 1, 2031 to Dec 31, 2031)');
    expect([...host.querySelectorAll('.ven-rock-title')].map(n => n.textContent)).toContain('Reach profit');
    expect([...host.querySelectorAll('.ven-rock-title')].map(n => n.textContent)).not.toContain('Last year\'s');
    await choose(host.querySelector<HTMLSelectElement>('#rg-g1')!, 'done');
    expect(c.updateGoal).toHaveBeenCalledWith('g1', { status: 'done' });
  });

  it('rates six parts of the business, saves each rating, and cannot close until all are rated', async () => {
    const c = client({ open: [planning()], recent: [] });
    const { host, button, click, choose } = await show(<Meetings nodeId="n1" client={c} />);
    await click(step(host, 2));
    expect([...host.querySelectorAll('.ven-rock-title')].map(n => n.textContent)).toEqual(['Vision', 'People', 'Data', 'Issues', 'Process', 'Traction']);
    await choose(host.querySelector<HTMLSelectElement>('#hc-vision')!, '4');
    expect(c.saveNotes).toHaveBeenLastCalledWith('p-quarterly', undefined, { vision: 4 });
    expect(host.querySelector<HTMLSelectElement>('#hc-vision')!.value).toBe('4');
    await click(step(host, 6));
    expect(host.textContent).toContain('Still to rate in the health check: People, Data, Issues, Process, Traction.');
    expect(button('Close the meeting')!.disabled).toBe(true);
    await click(step(host, 2));
    for (const key of ['people', 'data', 'issues', 'process', 'traction']) await choose(host.querySelector<HTMLSelectElement>(`#hc-${key}`)!, '3');
    await click(step(host, 6));
    expect(host.textContent).not.toContain('Still to rate');
    await click(button('Close the meeting')!);
    expect(c.closeMeeting).toHaveBeenCalledWith('p-quarterly', 8);
  });

  it('shows the vision in force with a way to revise it, and sets next quarter\'s rocks (and next year\'s goals)', async () => {
    const c = client({ open: [planning('annual')], recent: [] });
    const { host, click, type } = await show(<Meetings nodeId="n1" client={c} />);
    const field = (label: string) => ([...host.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))?.control ?? null) as HTMLInputElement | null;
    await click(step(host, 3));
    expect(host.textContent).toContain('No version has been adopted yet.');
    expect(host.querySelector('a[href="/projects/n1/vision"]')).not.toBeNull();
    await click(step(host, 4));
    expect(host.querySelector('#ven-part-h')!.textContent).toBe('5. Next year');
    expect(host.textContent).toContain('Rocks for the next quarter (Jul 1, 2031 to Sep 30, 2031)');
    expect(host.textContent).toContain('Goals for the next year (Jan 1, 2032 to Dec 31, 2032)');
    await type(field('New rock')!, 'Launch the app');
    await act(async () => { field('New rock')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.createRock).toHaveBeenCalledWith('n1', { title: 'Launch the app', owner: 'owner', isCompanyRock: false, quarterStart: '2031-07-01' });
    await type(field('New goal')!, 'Double sales');
    await act(async () => { field('New goal')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.createGoal).toHaveBeenCalledWith('n1', { title: 'Double sales', owner: 'owner', targetDate: '2032-12-31' });
  });

  it('keeps a quarterly and a weekly meeting open together, and switches between them', async () => {
    const c = client({ open: [planning(), meeting()], recent: [] });
    const { host, button, click } = await show(<Meetings nodeId="n1" client={c} />);
    expect(host.querySelector('#ven-part-h')!.textContent).toBe('1. Check-in');
    expect([...host.querySelectorAll('[aria-label="Meetings in progress"] button')].map(b => b.textContent)).toEqual(['Quarterly planning', 'Weekly meeting']);
    await click(button('Weekly meeting')!);
    expect(parts(host).map(b => b.textContent)[1]).toBe('2. Scorecard');
    await click(button('Quarterly planning')!);
    expect(parts(host).map(b => b.textContent)[1]).toBe('2. Review the quarter');
  });

  it('opens a past planning meeting to read what it saw, set and rated', async () => {
    const past = meeting({ id: 'old', kind: 'annual', status: 'closed', heldOn: '2031-12-20', quarterStart: '2031-10-01', rating: 9, snapshot: planSnap(), notes: { review: 'A good year' }, closedAt: '2031-12-20T16:00:00Z' });
    const c = client({ open: [], recent: [past] });
    const { host, named, click } = await show(<Meetings nodeId="n1" client={c} />);
    expect(host.querySelector('[aria-labelledby="ven-past-h"]')!.textContent).toContain('yearly planning');
    expect(host.querySelector('[aria-labelledby="ven-past-h"]')!.textContent).toContain('1 of 2 rocks done, 1 carried on, 1 set for the next quarter, health 3.5 of 5, 1 of 1 goals done');
    await click(named('View the meeting of Dec 20, 2031, yearly planning')!);
    const view = host.querySelector('.ven-past')!;
    expect(view.textContent).toContain('Yearly planning, held Dec 20, 2031, rated 9 out of 10');
    expect(view.textContent).toContain('Quarter reviewed (Oct 1, 2031 to Dec 31, 2031)');
    expect(view.textContent).toContain('Hire');
    expect(view.textContent).toContain('Not done, carried on');
    expect(view.textContent).toContain('Reach profit');
    expect(view.textContent).toContain('Set for the next year: Double sales.');
    expect(view.textContent).toContain('Vision4 of 5');
    expect(view.textContent).toContain('Vision version 3 was in force, with a draft in progress.');
    expect(view.textContent).toContain('A good year');
  });
});
