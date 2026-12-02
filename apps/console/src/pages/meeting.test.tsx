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
import type { Meeting, MeetingList, MeetingSnapshot } from './meeting-data.js';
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
  id: 'm1', nodeId: 'n1', kind: 'weekly', status: 'open', heldOn: NOW, startedAt: '2031-04-07T14:00:00Z', closedAt: null, notes: {}, rating: null, snapshot: null, ...over,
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
  const state = { ...initial };
  const c: MeetingPageClient = {
    loadMeetings: vi.fn(async () => ({ state: 'ok' as const, data: { open: state.open, recent: state.recent } })),
    loadNodes: vi.fn(async () => ({ state: 'ok' as const, data: nodes })),
    startMeeting: vi.fn(async () => { state.open = meeting(); return state.open; }),
    saveNotes: vi.fn(async (_id: string, notes) => { state.open = { ...state.open!, notes: { ...state.open!.notes, ...notes } }; return state.open; }),
    closeMeeting: vi.fn(async (_id: string, rating: number) => { const m = { ...state.open!, status: 'closed' as const, rating, snapshot: snap() }; state.open = null; state.recent = [m, ...state.recent]; return m; }),
    discardMeeting: vi.fn(async () => { state.open = null; }),
    loadScorecard: vi.fn(async () => ({ state: 'ok' as const, data: { card: card(), nodes } })),
    loadTraction: vi.fn(async () => ({ state: 'ok' as const, data: { traction: plan(), nodes } })),
    loadTodos: vi.fn(async () => ({ state: 'ok' as const, data: { todos: [task('Call the bank', { dueOn: '2031-04-03', status: 'done' }), task('Pay the invoice', { dueOn: '2031-04-05' })], nodes } })),
    loadIssues: vi.fn(async () => ({ state: 'ok' as const, data: { issues: [issue('Late deliveries'), issue('Hiring', { horizon: 'long_term' })], nodes } })),
    updateRock: vi.fn(async () => rock('x')), updateTask: vi.fn(async () => task('x')), createTodo: vi.fn(async () => task('new')),
    updateIssue: vi.fn(async () => issue('x')), createIssue: vi.fn(async () => issue('new')), ...over,
  };
  return c;
}

describe('Meetings', () => {
  it('offers to start one, and lists past meetings with what each saw, opening one to read its snapshot and notes', async () => {
    const c = client({ open: null, recent: [closed('p2', '2031-03-31', 9, { checkin: 'A big order', headlines: '<b>Customer wrote in</b>' }), closed('p1', '2031-03-24', 6)] });
    const { host, button, named, click } = await show(<Meetings nodeId="n1" client={c} />);
    expect(host.querySelector('#ven-meet-h')!.textContent).toBe('Shop: weekly meeting');
    expect(button("Start this week's meeting")).toBeDefined();
    expect(host.querySelector('[aria-labelledby="ven-part-h"]')).toBeNull();
    expect(host.querySelector('[aria-labelledby="ven-past-h"]')!.textContent).toContain('Rated 9. 1 of 1 numbers off track, 1 of 1 rocks on track, 50% of to-dos done, 1 issue solved.');
    await click(named('View the meeting of Mar 31, 2031')!);
    const past = host.querySelector('.ven-past')!;
    expect(past.textContent).toContain('rated 9 out of 10');
    expect(past.textContent).toContain('Sales');
    expect(past.textContent).toContain('Open the store');
    expect(past.textContent).toContain('1 of 2 to-dos done (50%)');
    expect(past.textContent).toContain('Solved: Late deliveries');
    expect(past.textContent).toContain('A big order');
    expect(past.querySelector('b')).toBeNull(); // notes are text, never markup
    expect(past.textContent).toContain('<b>Customer wrote in</b>');
  });

  it('starts a meeting and shows the first part', async () => {
    const c = client({ open: null, recent: [] });
    const { host, button, click, part } = await show(<Meetings nodeId="n1" client={c} />);
    await click(button("Start this week's meeting")!);
    expect(c.startMeeting).toHaveBeenCalledWith('n1');
    expect(part()).toBe('1. Check-in');
    expect([...host.querySelectorAll('.ven-step-btn')].map(b => b.textContent)).toEqual(['1. Check-in', '2. Scorecard', '3. Rocks', '4. Headlines', '5. To-dos', '6. Issues', '7. Wrap-up']);
    expect(host.textContent).toContain('Start with the good news');
  });

  it('keeps notes when moving between parts, and starts the notes from what was saved', async () => {
    const c = client({ open: meeting({ notes: { checkin: 'Saved earlier' } }), recent: [] });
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
    const c = client({ open: meeting(), recent: [] });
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
    const c = client({ open: meeting(), recent: [] });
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
    const c = client({ open: meeting(), recent: [] });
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
    const c = client({ open: meeting(), recent: [] });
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
    const c = client({ open: meeting(), recent: [] });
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
    const failing = await show(<Meetings nodeId="n1" client={client({ open: null, recent: [] }, { startMeeting })} />);
    await failing.click(failing.button("Start this week's meeting")!);
    expect(failing.host.querySelector('[role="alert"]')!.textContent).toBe('A meeting is already open');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const archived = await show(<Meetings nodeId="n1" client={client({ open: null, recent: [] }, {}, [node({ archivedAt: '2031-01-01T00:00:00Z' })])} />);
    expect(archived.host.textContent).toContain('This business is archived');
    expect(archived.button("Start this week's meeting")!.disabled).toBe(true);
  });

  it('shows Locked when signed out, and no such business for an unknown one', async () => {
    const locked = await show(<Meetings nodeId="n1" client={client({ open: null, recent: [] }, { loadMeetings: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(locked.host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const unknown = await show(<Meetings nodeId="zzz" client={client({ open: null, recent: [] })} />);
    expect(unknown.host.querySelector('[role="alert"]')!.textContent).toContain('No such business');
  });
});
