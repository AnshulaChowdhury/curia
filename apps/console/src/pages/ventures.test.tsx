// @vitest-environment happy-dom
// The Projects pages as the owner uses them: adding and putting away businesses, and writing, saving and adopting a vision.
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

// The vision page also lists the long-term issues; the other tests have none to show.
vi.mock('./issues-data.js', () => ({ issuesClient: { loadIssues: async () => ({ state: 'locked' }) } }));

import { Projects, type ProjectsClient } from './ProjectsPage.js';
import { Vision, type VisionClient } from './VisionPage.js';
import { VentureFailed, createVentureClient, type VentureNode, type VisionContent, type VisionVersion, type VisionView } from './venture-data.js';
import { emptyVision } from './venture-utils.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, name: string, over: Partial<VentureNode> = {}): VentureNode => ({
  id, parentId: null, name, kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});
const version = (n: number, status: VisionVersion['status'], content: VisionContent, revision = 1): VisionVersion =>
  ({ version: n, status, content, revision, adoptedAt: status === 'draft' ? null : '2031-03-02T12:00:00Z', updatedAt: '2031-03-02T12:00:00Z' });
const written = (purpose: string): VisionContent => ({ ...emptyVision(), coreFocus: { purpose, niche: '' } });

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined;
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = (form: HTMLFormElement) => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  return { host, button, click, type, submit };
}

describe('Businesses', () => {
  const client = (over: Partial<ProjectsClient> = {}): ProjectsClient => ({
    loadNodes: vi.fn(async () => ({ state: 'ok' as const, data: [node('h', 'Holdings', { kind: 'company', visionVersion: 2 }), node('a', 'Alpha', { parentId: 'h', hasDraft: true }), node('old', 'Old Shop', { archivedAt: '2031-01-01T00:00:00Z' })] })),
    createNode: vi.fn(async () => node('new', 'New')), updateNode: vi.fn(async () => node('a', 'Alpha')),
    archiveNode: vi.fn(async () => node('a', 'Alpha')), restoreNode: vi.fn(async () => node('old', 'Old Shop')), ...over,
  });

  it('lists the businesses with where each one sits and how its vision stands, linking each to its vision', async () => {
    const { host } = await show(<Projects client={client()} />);
    const names = [...host.querySelectorAll('.ven-node-name')].map(n => n.textContent);
    expect(names).toEqual(['Holdings', 'Alpha']);
    expect(host.textContent).toContain('Vision version 2');
    expect(host.textContent).toContain('Vision draft in progress');
    expect(host.querySelector('a.ven-node-name[href="/projects/a/vision"]')).not.toBeNull();
    // An archived business is out of the way until asked for, and cannot be opened.
    expect(host.textContent).not.toContain('Old Shop');
  });

  it('shows archived businesses when asked, with a way to restore them', async () => {
    const c = client();
    const { host, click, button } = await show(<Projects client={c} />);
    await click(host.querySelector<HTMLInputElement>('.ven-check input')!);
    expect(host.textContent).toContain('Old Shop');
    expect(host.querySelector('a.ven-node-name[href="/projects/old/vision"]')).toBeNull();
    await click(button('Restore')!);
    expect(c.restoreNode).toHaveBeenCalledWith('old');
    expect(host.textContent).toContain('Restored Old Shop.');
  });

  it('adds a business, under another when chosen, and says what the server refused', async () => {
    const createNode = vi.fn()
      .mockRejectedValueOnce(new VentureFailed('A business with that name is already there', 409))
      .mockResolvedValueOnce(node('new', 'Gamma'));
    const { host, click, button, type, submit } = await show(<Projects client={client({ createNode })} />);
    await click(button('Add a business')!);
    const form = host.querySelector<HTMLFormElement>('form.ven-form')!;
    await type(form.querySelector<HTMLInputElement>('input[type="text"]')!, 'Gamma');
    const under = form.querySelectorAll('select')[1]!;
    await act(async () => { under.value = 'h'; under.dispatchEvent(new Event('change', { bubbles: true })); });
    await submit(form);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('A business with that name is already there');
    await submit(form);
    expect(createNode).toHaveBeenLastCalledWith({ name: 'Gamma', kind: 'business', parentId: 'h', timezone: null, fiscalYearStartMonth: 1 });
    expect(host.querySelector('form.ven-form')).toBeNull();
    expect(host.textContent).toContain('Added Gamma.');
  });

  it('archives a business and says so, or says why not', async () => {
    const archiveNode = vi.fn().mockRejectedValueOnce(new VentureFailed('Archive the businesses under it first', 409)).mockResolvedValueOnce(node('a', 'Alpha'));
    const { host, click } = await show(<Projects client={client({ archiveNode })} />);
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="Archive Holdings"]')!);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Archive the businesses under it first');
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="Archive Alpha"]')!);
    expect(host.textContent).toContain('Archived Alpha.');
  });

  it('offers no business to move under itself or one of its own', async () => {
    const { host, click } = await show(<Projects client={client()} />);
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="Edit Holdings"]')!);
    const options = [...host.querySelectorAll('form.ven-form select')[1]!.querySelectorAll('option')].map(o => o.textContent);
    expect(options).toEqual(['Nothing (top level)']);
  });

  it('shows Locked, and no businesses, when the owner is not signed in', async () => {
    const { host } = await show(<Projects client={client({ loadNodes: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
    expect(host.querySelector('.ven-tree')).toBeNull();
  });
});

describe('Vision', () => {
  const view = (over: Partial<VisionView> = {}): VisionView => ({ current: null, draft: null, history: [], ...over });
  const client = (vision: VisionView, over: Partial<VisionClient> = {}, nodes: VentureNode[] = [node('h', 'Holdings'), node('n1', 'Alpha', { parentId: 'h' })]): VisionClient => ({
    loadVision: vi.fn(async () => ({ state: 'ok' as const, data: { nodes, vision } })),
    getVersion: vi.fn(async () => version(1, 'superseded', written('Old words'))),
    saveDraft: vi.fn(async (_id: string, content: VisionContent, rev: number | null) => version(1, 'draft', content, (rev ?? 0) + 1)),
    discardDraft: vi.fn(async () => undefined), adopt: vi.fn(async () => version(1, 'current', written('x'))), ...over,
  });
  const purpose = (host: HTMLElement) => [...host.querySelectorAll('label')].find(l => l.textContent === 'Purpose')!.control as HTMLTextAreaElement;

  it('names the business by where it sits and opens on the draft, else the adopted version', async () => {
    const adopted = version(1, 'current', written('Adopted purpose'));
    const { host } = await show(<Vision nodeId="n1" client={client(view({ current: adopted, history: [{ version: 1, status: 'current', adoptedAt: adopted.adoptedAt }] }))} />);
    expect(host.querySelector('#ven-vision-h')!.textContent).toBe('Holdings / Alpha');
    expect(purpose(host).value).toBe('Adopted purpose');
    expect(host.textContent).toContain('Version 1 adopted');

    document.body.innerHTML = '';
    act(() => root?.unmount());
    const draft = version(2, 'draft', written('Draft purpose'), 3);
    const shown = await show(<Vision nodeId="n1" client={client(view({ current: adopted, draft }))} />);
    expect(purpose(shown.host).value).toBe('Draft purpose');
    expect(shown.host.textContent).toContain('A draft is in progress.');
  });

  it('keeps Save and Adopt off until something is written, and saves the draft with the revision it saw', async () => {
    const c = client(view({ draft: version(2, 'draft', written('Start'), 4) }));
    const { host, button, type, click } = await show(<Vision nodeId="n1" client={c} />);
    expect(button('Save draft')!.disabled).toBe(true);
    await type(purpose(host), 'Start, improved');
    expect(host.textContent).toContain('Unsaved changes');
    await click(button('Save draft')!);
    expect(c.saveDraft).toHaveBeenCalledWith('n1', expect.objectContaining({ coreFocus: { purpose: 'Start, improved', niche: '' } }), 4);
    expect(host.textContent).toContain('Draft saved (version 1).');
    expect(host.textContent).not.toContain('Unsaved changes');
    // The next save carries the revision the server just gave.
    await type(purpose(host), 'Again');
    await click(button('Save draft')!);
    expect(vi.mocked(c.saveDraft).mock.calls[1]![2]).toBe(5);
  });

  it('saves first and then adopts, with the revision the save returned', async () => {
    const c = client(view());
    const { host, button, type, click } = await show(<Vision nodeId="n1" client={c} />);
    expect(button('Adopt draft')!.disabled).toBe(true);
    await type(purpose(host), 'First words');
    await click(button('Save and adopt')!);
    expect(c.saveDraft).toHaveBeenCalledWith('n1', expect.anything(), null);
    expect(c.adopt).toHaveBeenCalledWith('n1', 1);
    expect(host.textContent).toContain('Version 1 adopted.');
  });

  it('does not overwrite a draft somebody else saved: it says so, keeps the edits, and offers a reload', async () => {
    const stale = vi.fn(async () => { throw new VentureFailed('The draft changed since you opened it. Reload to see the latest.', 409); });
    const c = client(view({ draft: version(2, 'draft', written('Start'), 1) }), { saveDraft: stale });
    const { host, button, type, click } = await show(<Vision nodeId="n1" client={c} />);
    await type(purpose(host), 'My edits');
    await click(button('Save draft')!);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('The draft changed since you opened it');
    expect(purpose(host).value).toBe('My edits');
    await click(button('Reload (drops your edits)')!);
    expect(c.loadVision).toHaveBeenCalledTimes(2);
    expect(purpose(host).value).toBe('Start');
  });

  it('discards a draft only after asking', async () => {
    const c = client(view({ current: version(1, 'current', written('Kept')), draft: version(2, 'draft', written('Scrap'), 1) }));
    const { host, button, click } = await show(<Vision nodeId="n1" client={c} />);
    await click(button('Discard draft')!);
    expect(c.discardDraft).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('The adopted version stays as it is');
    await click(button('Keep it')!);
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await click(button('Discard draft')!);
    await click(button('Discard')!);
    expect(c.discardDraft).toHaveBeenCalledWith('n1');
  });

  it('shows an old version read-only, and copies it into the form on request', async () => {
    const adopted = version(2, 'current', written('Now'));
    const c = client(view({ current: adopted, history: [{ version: 2, status: 'current', adoptedAt: adopted.adoptedAt }, { version: 1, status: 'superseded', adoptedAt: '2030-01-01T00:00:00Z' }] }));
    const { host, button, click } = await show(<Vision nodeId="n1" client={c} />);
    await click(button('View version 1')!);
    expect(c.getVersion).toHaveBeenCalledWith('n1', 1);
    const panel = host.querySelector('.ven-view')!;
    expect(panel.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(true);
    expect(panel.textContent).toContain('Version 1');
    await click(button('Use as draft')!);
    expect(host.querySelector('.ven-view')).toBeNull();
    expect(purpose(host).value).toBe('Old words');
    expect(host.textContent).toContain('Unsaved changes');
  });

  it('cannot be edited while the business is archived', async () => {
    const c = client(view(), {}, [node('n1', 'Alpha', { archivedAt: '2031-01-01T00:00:00Z' })]);
    const { host } = await show(<Vision nodeId="n1" client={c} />);
    expect(host.textContent).toContain('This business is archived');
    expect(purpose(host).disabled).toBe(true);
  });

  it('shows text as text, never as markup', async () => {
    const c = client(view({ current: version(1, 'current', written('<img src=x onerror=alert(1)>')) }));
    const { host } = await show(<Vision nodeId="n1" client={c} />);
    expect(host.querySelector('img')).toBeNull();
    expect(purpose(host).value).toBe('<img src=x onerror=alert(1)>');
  });

  it('adds and removes core values, up to the limit', async () => {
    const { host, button, click } = await show(<Vision nodeId="n1" client={client(view())} />);
    for (let i = 0; i < 8; i += 1) await click(button('Add a core value')!);
    expect(host.querySelectorAll('.ven-value')).toHaveLength(8);
    expect(button('Add a core value')!.disabled).toBe(true);
    await click(button('Remove core value 1')!);
    expect(host.querySelectorAll('.ven-value')).toHaveLength(7);
  });

  it('lists the open long-term issues, read-only, with a way to the issues list', async () => {
    const mk = (id: string, title: string, horizon: 'short_term' | 'long_term', status = 'open') => ({ id, title, horizon, status });
    const issues = { loadIssues: vi.fn(async () => ({ state: 'ok' as const, data: { nodes: [], issues: [mk('1', 'Open a second site', 'long_term'), mk('2', 'Fix the till', 'short_term'), mk('3', 'Old idea', 'long_term', 'dropped')] } })) };
    const { host } = await show(<Vision nodeId="n1" client={client(view())} issues={issues as never} />);
    expect([...host.querySelectorAll('[aria-labelledby="ven-longterm-h"] li')].map(li => li.textContent)).toEqual(['Open a second site']);
    expect(host.querySelector('[aria-labelledby="ven-longterm-h"] a')!.getAttribute('href')).toBe('/projects/n1/issues');
  });

  it('says no such business when the id is unknown, and Locked when signed out', async () => {
    const unknown = await show(<Vision nodeId="zzz" client={client(view())} />);
    expect(unknown.host.querySelector('[role="alert"]')!.textContent).toContain('No such business');
    act(() => root?.unmount()); document.body.innerHTML = '';
    const locked = await show(<Vision nodeId="n1" client={client(view(), { loadVision: vi.fn(async () => ({ state: 'locked' as const })) })} />);
    expect(locked.host.querySelector('[role="alert"]')!.textContent).toContain('Locked');
  });
});

describe('the client', () => {
  it('turns 401 and 403 into locked and any other failure into an error without the server\'s words', async () => {
    const answer = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
    expect((await createVentureClient(answer(401)).loadNodes()).state).toBe('locked');
    expect((await createVentureClient(answer(403)).loadNodes()).state).toBe('locked');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await createVentureClient(answer(500, { error: 'boom at 10.0.0.5' })).loadNodes()).toEqual({ state: 'error', message: 'Could not load the businesses.' });
    error.mockRestore();
  });

  it('sends what the server expects, and raises its words on a refusal', async () => {
    const f = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ node: { id: 'x' }, draft: { revision: 2 } }), { status: 200 }));
    const c = createVentureClient(f);
    await c.createNode({ name: 'Acme', parentId: null });
    expect(f).toHaveBeenLastCalledWith('/api/ventures/nodes', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Acme', parentId: null }) }));
    await c.saveDraft('a/b', emptyVision(), null);
    expect(f.mock.calls.at(-1)![0]).toBe('/api/ventures/nodes/a%2Fb/vision/draft');
    await c.discardDraft('x');
    expect(f.mock.calls.at(-1)![1]).toEqual({ method: 'DELETE' });
    const refused = createVentureClient(vi.fn(async () => new Response(JSON.stringify({ error: 'No such business' }), { status: 404 })));
    await expect(refused.archiveNode('x')).rejects.toMatchObject({ message: 'No such business', status: 404 });
  });
});
