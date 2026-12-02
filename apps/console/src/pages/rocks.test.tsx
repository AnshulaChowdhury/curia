// @vitest-environment happy-dom
// The plan pages as the owner uses them: goals, rocks, their tasks, and the weekly to-dos.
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

import { Rocks, type RocksClient } from './RocksPage.js';
import { Todos, type TodosClient } from './TodosPage.js';
import type { Goal, PlanTask, Rock, Traction } from './traction-data.js';
import { VentureFailed, type VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, name: string, over: Partial<VentureNode> = {}): VentureNode => ({
  id, parentId: null, name, kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});
const goal = (id: string, over: Partial<Goal> = {}): Goal => ({ id, nodeId: 'n1', title: id, doneDefinition: '', owner: 'owner', targetDate: '2031-12-31', status: 'open', position: 0, ...over });
const rock = (id: string, over: Partial<Rock> = {}): Rock => ({
  id, nodeId: 'n1', goalId: null, title: id, doneDefinition: '', owner: 'owner', isCompanyRock: false, quarterStart: '2031-04-01', dueOn: '2031-06-30',
  status: 'on_track', carriedFromId: null, position: 0, ...over,
});
const task = (id: string, over: Partial<PlanTask> = {}): PlanTask => ({
  taskId: id, nodeId: 'n1', kind: 'rock_task', rockId: 'r1', goalId: null, issueId: null, title: id, description: '', owner: 'owner', status: 'open', dueOn: null,
  createdAt: '2031-04-02T00:00:00Z', updatedAt: '2031-04-02T00:00:00Z', ...over,
});
const traction = (over: Partial<Traction> = {}): Traction => ({
  node: { id: 'n1', name: 'Shop', fiscalYearStartMonth: 1, timezone: null }, quarter: { start: '2031-04-01', end: '2031-06-30' },
  goals: [], rocks: [], tasks: [], below: [], ...over,
});

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined;
  const named = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const choose = (el: HTMLSelectElement, value: string) => act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  const field = (label: string) => ([...host.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))?.control ?? null) as HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement | null;
  const submit = (form: Element) => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  return { host, button, named, click, type, choose, field, submit };
}

describe('Rocks', () => {
  const client = (t: Traction, over: Partial<RocksClient> = {}, nodes: VentureNode[] = [node('n1', 'Shop')]): RocksClient => ({
    loadTraction: vi.fn(async () => ({ state: 'ok' as const, data: { traction: t, nodes } })),
    createGoal: vi.fn(async () => goal('g-new')), updateGoal: vi.fn(async () => goal('g1')),
    createRock: vi.fn(async () => rock('r-new')), updateRock: vi.fn(async () => rock('r1')),
    createRockTask: vi.fn(async () => task('t-new')), createGoalTask: vi.fn(async () => task('t-new')), updateTask: vi.fn(async () => task('t1')), ...over,
  });
  const full = () => traction({
    goals: [goal('g1', { title: 'Reach profit' }), goal('g2', { title: 'Old aim', status: 'dropped' })],
    rocks: [rock('r2', { title: 'Open the store', isCompanyRock: true, goalId: 'g1' }), rock('r1', { title: 'Hire a chemist', doneDefinition: 'Offer accepted' })],
    tasks: [task('t1', { title: 'Write the brief', rockId: 'r1' }), task('t2', { title: 'Post the job', rockId: 'r1', status: 'done' }), task('t3', { title: 'Review in June', kind: 'goal_task', rockId: null, goalId: 'g1' })],
  });

  it('shows the quarter, the goals, and the rocks with company ones first, each with its tasks and progress', async () => {
    const { host } = await show(<Rocks nodeId="n1" client={client(full())} />);
    expect(host.querySelector('#ven-plan-h')!.textContent).toBe('Shop');
    expect(host.textContent).toContain('Rocks for Apr to Jun 2031');
    expect([...host.querySelectorAll('.ven-sub')].map(h => h.textContent)).toEqual(['For the whole business', 'Individual']);
    expect([...host.querySelectorAll('.ven-rock-title')].map(n => n.textContent)).toEqual(['Reach profit', 'Old aim', 'Open the store', 'Hire a chemist']);
    expect(host.textContent).toContain('Towards Reach profit');
    expect(host.textContent).toContain('1 of 2 tasks done');
    expect(host.textContent).toContain('Done when: Offer accepted');
    expect(host.textContent).toContain('Write the brief');
    expect(host.textContent).toContain('Review in June');
  });

  it('moves between quarters, and back to this one', async () => {
    // Like the server, answer with the quarter asked for.
    const c = client(full(), { loadTraction: vi.fn(async (_id: string, q?: string) => ({ state: 'ok' as const, data: { traction: { ...full(), quarter: q ? { start: q, end: q } : { start: '2031-04-01', end: '2031-06-30' } }, nodes: [node('n1', 'Shop')] } })) });
    const { button, click } = await show(<Rocks nodeId="n1" client={c} />);
    await click(button('Next quarter')!);
    expect(c.loadTraction).toHaveBeenLastCalledWith('n1', '2031-07-01');
    await click(button('Previous quarter')!);
    expect(c.loadTraction).toHaveBeenLastCalledWith('n1', '2031-04-01');
    await click(button('This quarter')!);
    expect(c.loadTraction).toHaveBeenLastCalledWith('n1', undefined);
  });

  it('adds a goal, and says what the server refused without closing the form', async () => {
    const createGoal = vi.fn().mockRejectedValueOnce(new VentureFailed('Target date is required', 400)).mockResolvedValueOnce(goal('g-new'));
    const c = client(full(), { createGoal });
    const { host, button, click, type, field, submit } = await show(<Rocks nodeId="n1" client={c} />);
    await click(button('Add a goal')!);
    await type(field('Goal')!, 'Break even');
    await type(field('Meet it by')!, '2031-12-31');
    const form = host.querySelector('form.ven-form')!;
    await submit(form);
    expect(host.querySelector('form [role="alert"]')!.textContent).toBe('Target date is required');
    await submit(form);
    expect(createGoal).toHaveBeenLastCalledWith('n1', { title: 'Break even', doneDefinition: '', owner: 'owner', targetDate: '2031-12-31' });
    expect(host.querySelector('form.ven-form')).toBeNull();
    expect(host.textContent).toContain('Added Break even.');
  });

  it('adds a rock to the quarter shown, due on its last day unless changed, towards a goal', async () => {
    const c = client(full());
    const { host, button, click, type, choose, field, submit } = await show(<Rocks nodeId="n1" client={c} />);
    await click(button('Add a rock')!);
    await type(field('Rock')!, 'Launch the app');
    await choose(field('Towards goal') as HTMLSelectElement, 'g1');
    const options = [...(field('Towards goal') as HTMLSelectElement).options].map(o => o.textContent);
    expect(options).toEqual(['None', 'Reach profit']); // a dropped goal is not offered
    await submit(host.querySelector('form.ven-form')!);
    expect(c.createRock).toHaveBeenCalledWith('n1', { title: 'Launch the app', doneDefinition: '', owner: 'owner', isCompanyRock: false, goalId: 'g1', dueOn: '2031-06-30', quarterStart: '2031-04-01' });
  });

  it('changes a rock\'s status and edits its words, without moving it to another quarter', async () => {
    const c = client(full());
    const { host, named, click, choose, type, field, submit } = await show(<Rocks nodeId="n1" client={c} />);
    await choose(host.querySelector<HTMLSelectElement>('#rs-r1')!, 'off_track');
    expect(c.updateRock).toHaveBeenCalledWith('r1', { status: 'off_track' });
    await click(named('Edit Hire a chemist')!);
    await type(field('Rock')!, 'Hire two chemists');
    await submit(host.querySelector('form.ven-form')!);
    const [id, body] = vi.mocked(c.updateRock).mock.calls.at(-1)!;
    expect(id).toBe('r1');
    expect(body).toMatchObject({ title: 'Hire two chemists', goalId: null, isCompanyRock: false });
    expect(body).not.toHaveProperty('quarterStart');
  });

  it('adds a task under a rock and under a goal, and finishes, reopens and puts one away', async () => {
    const c = client(full());
    const { host, named, button, click, type, field, submit } = await show(<Rocks nodeId="n1" client={c} />);
    const rockItem = [...host.querySelectorAll('.ven-rock')].find(li => li.textContent?.includes('Hire a chemist'))!;
    await click([...rockItem.querySelectorAll('button')].find(b => b.textContent === 'Add a task')!);
    await type(rockItem.querySelector<HTMLInputElement>('.ven-task-form input[type="text"]')!, 'Draft the offer');
    await submit(rockItem.querySelector('.ven-task-form')!);
    expect(c.createRockTask).toHaveBeenCalledWith('r1', { title: 'Draft the offer', owner: 'owner', description: '' });
    void button; void field;
    await click(named('Mark Write the brief done')!);
    expect(c.updateTask).toHaveBeenLastCalledWith('t1', { status: 'done' });
    await click(named('Reopen Post the job')!);
    expect(c.updateTask).toHaveBeenLastCalledWith('t2', { status: 'open' });
    await click(named('Put away Write the brief')!);
    expect(c.updateTask).toHaveBeenLastCalledWith('t1', { status: 'cancelled' });
    const goalItem = [...host.querySelectorAll('.ven-node')].find(li => li.textContent?.includes('Reach profit'))!;
    await click([...goalItem.querySelectorAll('button')].find(b => b.textContent === 'Add a task')!);
    await type(goalItem.querySelector<HTMLInputElement>('.ven-task-form input[type="text"]')!, 'Book a review');
    await submit(goalItem.querySelector('.ven-task-form')!);
    expect(c.createGoalTask).toHaveBeenCalledWith('g1', { title: 'Book a review', owner: 'owner', description: '' });
  });

  it('shows the rocks of businesses under it, read-only', async () => {
    const t = full();
    t.below = [{ nodeId: 'kid', nodeName: 'Lab', rock: rock('rk', { title: 'Hire a chemist', nodeId: 'kid', owner: 'curia', status: 'off_track' }) }];
    const { host } = await show(<Rocks nodeId="n1" client={client(t)} />);
    const below = host.querySelector('[aria-labelledby="ven-below-h"]')!;
    expect(below.textContent).toContain('Lab');
    expect(below.textContent).toContain('Off track, due Jun 30, 2031');
    expect(below.querySelector('select, input, textarea')).toBeNull();
    expect(below.querySelector('a')!.getAttribute('href')).toBe('/projects/kid/rocks');
  });

  it('cannot be changed while the business is archived', async () => {
    const { host, button } = await show(<Rocks nodeId="n1" client={client(full(), {}, [node('n1', 'Shop', { archivedAt: '2031-01-01T00:00:00Z' })])} />);
    expect(host.textContent).toContain('This business is archived');
    expect(button('Add a rock')!.disabled).toBe(true);
    expect(button('Add a goal')!.disabled).toBe(true);
    expect(host.querySelector<HTMLSelectElement>('#rs-r1')!.disabled).toBe(true);
  });

  it('shows text as text, and Locked when signed out', async () => {
    const t = traction({ rocks: [rock('r1', { title: '<img src=x onerror=alert(1)>' })] });
    const shown = await show(<Rocks nodeId="n1" client={client(t)} />);
    expect(shown.host.querySelector('img')).toBeNull();
    expect(shown.host.textContent).toContain('<img src=x onerror=alert(1)>');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const locked = await show(<Rocks nodeId="n1" client={client(full(), { loadTraction: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(locked.host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
  });
});

describe('Todos', () => {
  const client = (todos: PlanTask[], over: Partial<TodosClient> = {}, nodes: VentureNode[] = [node('n1', 'Shop')]): TodosClient => ({
    loadTodos: vi.fn(async () => ({ state: 'ok' as const, data: { todos, nodes } })),
    createTodo: vi.fn(async () => task('new', { kind: 'todo', rockId: null })), updateTask: vi.fn(async () => task('t1')), ...over,
  });
  const todo = (id: string, over: Partial<PlanTask> = {}) => task(id, { kind: 'todo', rockId: null, ...over });

  it('lists the to-dos with how many are open, and says a blank day means a week', async () => {
    const { host, button, click } = await show(<Todos nodeId="n1" client={client([todo('Call the bank', { dueOn: '2031-04-09' }), todo('Sent the invoice', { status: 'done' })])} />);
    expect(host.querySelector('#ven-todos-h')!.textContent).toBe('Shop: to-dos');
    expect(host.textContent).toContain('1 open.');
    expect(host.textContent).toContain('Due Apr 9, 2031');
    await click(button('Add a to-do')!);
    expect(host.textContent).toContain('Left blank, it is due in a week.');
  });

  it('adds a to-do with no day (the server picks one), and finishes one', async () => {
    const c = client([todo('Call the bank')]);
    const { host, named, button, click, type, submit } = await show(<Todos nodeId="n1" client={c} />);
    await click(button('Add a to-do')!);
    await type(host.querySelector<HTMLInputElement>('.ven-task-form input[type="text"]')!, 'Order stock');
    await submit(host.querySelector('.ven-task-form')!);
    expect(c.createTodo).toHaveBeenCalledWith('n1', { title: 'Order stock', owner: 'owner', description: '' });
    await click(named('Mark Call the bank done')!);
    expect(c.updateTask).toHaveBeenCalledWith('t1'.replace('t1', 'Call the bank'), { status: 'done' });
  });

  it('says what the server refused beside the row', async () => {
    const updateTask = vi.fn(async () => { throw new VentureFailed('That task is done. Reopen it to change it.', 409); });
    const { host, named, click } = await show(<Todos nodeId="n1" client={client([todo('Call the bank')], { updateTask })} />);
    await click(named('Put away Call the bank')!);
    expect(host.querySelector('.ven-task [role="alert"]')!.textContent).toBe('That task is done. Reopen it to change it.');
  });

  it('cannot be changed while the business is archived, and says no such business for an unknown one', async () => {
    const archived = await show(<Todos nodeId="n1" client={client([todo('Call the bank')], {}, [node('n1', 'Shop', { archivedAt: '2031-01-01T00:00:00Z' })])} />);
    expect(archived.host.textContent).toContain('This business is archived');
    expect(archived.button('Add a to-do')!.disabled).toBe(true);
    act(() => root?.unmount()); document.body.innerHTML = '';
    const unknown = await show(<Todos nodeId="zzz" client={client([])} />);
    expect(unknown.host.querySelector('[role="alert"]')!.textContent).toContain('No such business');
  });
});
