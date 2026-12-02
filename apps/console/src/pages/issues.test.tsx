// @vitest-environment happy-dom
// The issues list as the owner uses it: raising, ranking, working through the three steps, solving and handing up.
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

import { Issues, type IssuesPageClient } from './IssuesPage.js';
import type { Issue } from './issues-data.js';
import type { PlanTask } from './traction-data.js';
import { VentureFailed, type VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, name: string, over: Partial<VentureNode> = {}): VentureNode => ({
  id, parentId: null, name, kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});
const issue = (id: string, over: Partial<Issue> = {}): Issue => ({
  id, nodeId: 'n1', horizon: 'short_term', title: id, detail: '', rootCause: '', discussion: '', solution: '', rank: 0, status: 'open', raisedBy: 'owner',
  source: 'manual', sourceRef: null, solvedAt: null, createdAt: '2031-04-01T00:00:00Z', todos: [], ...over,
});
const todo = (id: string, over: Partial<PlanTask> = {}): PlanTask => ({
  taskId: id, nodeId: 'n1', kind: 'todo', rockId: null, goalId: null, issueId: 'a', title: id, description: '', owner: 'owner', status: 'open', dueOn: null,
  createdAt: '2031-04-02T00:00:00Z', updatedAt: '2031-04-02T00:00:00Z', ...over,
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
  const field = (label: string) => ([...host.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))?.control ?? null) as (HTMLInputElement & HTMLTextAreaElement) | null;
  const submit = (form: Element) => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  return { host, button, named, click, type, field, submit };
}

const client = (issues: Issue[], over: Partial<IssuesPageClient> = {}, nodes: VentureNode[] = [node('n1', 'Shop')]): IssuesPageClient => ({
  loadIssues: vi.fn(async () => ({ state: 'ok' as const, data: { issues, nodes } })),
  createIssue: vi.fn(async () => issue('new')), updateIssue: vi.fn(async () => issue('a')), moveIssue: vi.fn(async () => undefined),
  escalateIssue: vi.fn(async () => issue('a')), createIssueTodo: vi.fn(async () => todo('t-new')), updateTask: vi.fn(async () => todo('t1')), ...over,
});
const all = () => [
  issue('a', { title: 'Late deliveries', detail: 'Three this month', todos: [todo('Ask the carrier', { taskId: 't1' })] }),
  issue('b', { title: 'Hiring is slow', raisedBy: 'curia' }),
  issue('c', { title: 'New market', horizon: 'long_term' }),
  issue('d', { title: 'Old problem', status: 'solved', solvedAt: '2031-03-02T12:00:00Z' }),
];

describe('Issues', () => {
  it('lists the open issues by kind with their place, and the finished ones apart', async () => {
    const { host } = await show(<Issues nodeId="n1" client={client(all())} />);
    expect(host.querySelector('#ven-issues-h')!.textContent).toBe('Shop: issues');
    const section = (kind: string) => [...host.querySelectorAll(`[aria-labelledby="ven-${kind}-h"] .ven-rock-title`)].map(n => n.textContent);
    expect(section('short_term')).toEqual(['Late deliveries', 'Hiring is slow']);
    expect(section('long_term')).toEqual(['New market']);
    expect(section('finished')).toEqual(['Old problem']);
    expect([...host.querySelectorAll('[aria-labelledby="ven-short_term-h"] .ven-rank')].map(n => n.textContent)).toEqual(['1', '2']);
    expect(host.textContent).toContain('Raised by Curia');
    expect(host.textContent).toContain('1 to-do open');
    expect(host.textContent).toContain('Three this month');
  });

  it('raises an issue, and says what the server refused without closing the form', async () => {
    const createIssue = vi.fn().mockRejectedValueOnce(new VentureFailed('There are already 200 open issues', 409)).mockResolvedValueOnce(issue('new'));
    const c = client(all(), { createIssue });
    const { host, button, click, type, field, submit } = await show(<Issues nodeId="n1" client={c} />);
    await click(button('Raise an issue')!);
    await type(field('Issue')!, 'Cash is tight');
    await type(field('What is happening')!, 'Two big invoices are late');
    const form = host.querySelector('form.ven-form')!;
    await submit(form);
    expect(host.querySelector('form [role="alert"]')!.textContent).toBe('There are already 200 open issues');
    await submit(form);
    expect(createIssue).toHaveBeenLastCalledWith('n1', { title: 'Cash is tight', detail: 'Two big invoices are late', horizon: 'short_term', raisedBy: 'owner' });
    expect(host.querySelector('form.ven-form')).toBeNull();
    expect(host.textContent).toContain('Raised Cash is tight.');
  });

  it('moves an issue up or down, and not past either end', async () => {
    const c = client(all());
    const { named, click } = await show(<Issues nodeId="n1" client={c} />);
    expect(named('Move Late deliveries up')!.disabled).toBe(true);
    expect(named('Move Hiring is slow down')!.disabled).toBe(true);
    expect(named('Move New market up')!.disabled).toBe(true);
    await click(named('Move Hiring is slow up')!);
    expect(c.moveIssue).toHaveBeenCalledWith('b', 'up');
    await click(named('Move Late deliveries down')!);
    expect(c.moveIssue).toHaveBeenLastCalledWith('a', 'down');
  });

  it('works an issue in three steps and saves the words of each', async () => {
    const c = client(all());
    const { host, named, button, click, type, field } = await show(<Issues nodeId="n1" client={c} />);
    await click(named('Work on Late deliveries')!);
    expect([...host.querySelectorAll('.ven-step legend')].map(l => l.textContent)).toEqual(['1. Identify', '2. Discuss', '3. Solve']);
    expect(button('Save')!.disabled).toBe(true);
    await type(field('What is behind it')!, 'One carrier');
    await type(field('What was said')!, 'Add a second');
    await type(field('What was decided')!, 'Sign a second carrier');
    await click(button('Save')!);
    expect(c.updateIssue).toHaveBeenCalledWith('a', { title: 'Late deliveries', detail: 'Three this month', rootCause: 'One carrier', discussion: 'Add a second', solution: 'Sign a second carrier' });
    expect(host.textContent).toContain('Saved Late deliveries.');
  });

  it('solves, drops, changes the kind of, and reopens an issue', async () => {
    const c = client(all());
    const { host, named, button, click } = await show(<Issues nodeId="n1" client={c} />);
    await click(named('Work on Late deliveries')!);
    await click(button('Move to long-term')!);
    expect(c.updateIssue).toHaveBeenLastCalledWith('a', { horizon: 'long_term' });
    await click(button('Drop')!);
    expect(c.updateIssue).toHaveBeenLastCalledWith('a', { status: 'dropped' });
    await click(button('Mark solved')!);
    expect(c.updateIssue).toHaveBeenLastCalledWith('a', { status: 'solved' });
    expect(host.textContent).toContain('Solved Late deliveries.');
    await click(named('Open Old problem')!);
    expect(host.querySelector<HTMLTextAreaElement>('.ven-working textarea')!.disabled).toBe(true);
    await click(button('Reopen')!);
    expect(c.updateIssue).toHaveBeenLastCalledWith('d', { status: 'open' });
  });

  it('offers to hand an issue up only when there is a business above, and does it', async () => {
    const without = client(all());
    const first = await show(<Issues nodeId="n1" client={without} />);
    await first.click(first.named('Work on Late deliveries')!);
    expect(first.button('Hand up to Holdings')).toBeUndefined();
    act(() => root?.unmount()); document.body.innerHTML = '';
    const nodes = [node('h', 'Holdings'), node('n1', 'Shop', { parentId: 'h' })];
    const c = client(all(), {}, nodes);
    const { host, named, button, click } = await show(<Issues nodeId="n1" client={c} />);
    expect(host.querySelector('#ven-issues-h')!.textContent).toBe('Holdings / Shop: issues');
    await click(named('Work on Late deliveries')!);
    await click(button('Hand up to Holdings')!);
    expect(c.escalateIssue).toHaveBeenCalledWith('a');
    expect(host.textContent).toContain('Handed Late deliveries up to Holdings.');
  });

  it('makes a to-do from an issue, and finishes one', async () => {
    const c = client(all());
    const { host, named, button, click, type, submit } = await show(<Issues nodeId="n1" client={c} />);
    await click(named('Work on Late deliveries')!);
    await click(button('Add a to-do')!);
    await type(host.querySelector<HTMLInputElement>('.ven-task-form input[type="text"]')!, 'Call the second carrier');
    await submit(host.querySelector('.ven-task-form')!);
    expect(c.createIssueTodo).toHaveBeenCalledWith('a', { title: 'Call the second carrier', owner: 'owner', description: '' });
    await click(named('Mark Ask the carrier done')!);
    expect(c.updateTask).toHaveBeenCalledWith('t1', { status: 'done' });
  });

  it('cannot be changed while the business is archived, and says no such business for an unknown one', async () => {
    const archived = await show(<Issues nodeId="n1" client={client(all(), {}, [node('n1', 'Shop', { archivedAt: '2031-01-01T00:00:00Z' })])} />);
    expect(archived.host.textContent).toContain('This business is archived');
    expect(archived.button('Raise an issue')!.disabled).toBe(true);
    expect(archived.named('Move Hiring is slow up')!.disabled).toBe(true);
    act(() => root?.unmount()); document.body.innerHTML = '';
    const unknown = await show(<Issues nodeId="zzz" client={client([])} />);
    expect(unknown.host.querySelector('[role="alert"]')!.textContent).toContain('No such business');
  });

  it('shows text as text, and Locked when signed out', async () => {
    const shown = await show(<Issues nodeId="n1" client={client([issue('x', { title: '<img src=x onerror=alert(1)>', detail: '<b>bold</b>' })])} />);
    expect(shown.host.querySelector('img')).toBeNull();
    expect(shown.host.querySelector('.ven-node b')).toBeNull();
    expect(shown.host.textContent).toContain('<img src=x onerror=alert(1)>');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const locked = await show(<Issues nodeId="n1" client={client([], { loadIssues: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(locked.host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
  });
});
