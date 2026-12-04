// @vitest-environment happy-dom
// A personal project as the owner meets it (ADR-098): made without a parent or fiscal year, listed with what it keeps,
// opened on its scorecard, and shown only its Scorecard, Issues, To-dos and Files tabs.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, className, children }: { to: string; params?: Record<string, string>; className?: string; children: ReactNode }) => (
    <a className={className} href={Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to)}>{children}</a>
  ),
  useParams: () => ({ nodeId: 'me' }),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));
// The assistant beside the page is not under test here.
vi.mock('./chat/ProjectsAssistant.js', () => ({ ProjectsAssistant: ({ children }: { children: (v: number) => ReactNode }) => <>{children(0)}</> }));

import { Projects, type ProjectsClient } from './ProjectsPage.js';
import { ProjectsShell, type ProjectsTab } from './ProjectsShell.js';
import type { VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node = (id: string, name: string, over: Partial<VentureNode> = {}): VentureNode => ({
  id, parentId: null, name, kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});
const nodes = [node('me', 'Fitness', { kind: 'personal' }), node('shop', 'Coffee shop')];
const loadNodes = vi.fn(async () => ({ state: 'ok' as const, data: nodes }));

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });
async function show(element: ReactElement) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
}
const tabs = () => [...host.querySelectorAll('a.ven-tab')].map(a => a.textContent);

describe('a personal project', () => {
  it('shows only its Scorecard, Issues, To-dos and Files tabs', async () => {
    await show(<ProjectsShell active="scorecard" nodeId="me" client={{ loadNodes }}><p>the scorecard</p></ProjectsShell>);
    expect(tabs()).toEqual(['Businesses', 'Data', 'Scorecard', 'To-dos', 'Issues', 'Files']);
    expect(host.textContent).toContain('the scorecard');
  });

  it('says so on a tab it does not keep, instead of showing it', async () => {
    for (const active of ['vision', 'proforma', 'rocks', 'meeting'] as ProjectsTab[]) {
      await show(<ProjectsShell active={active} nodeId="me" client={{ loadNodes }}><p>the {active} page</p></ProjectsShell>);
      expect(host.textContent).toContain('Not part of a personal project');
      expect(host.textContent).not.toContain(`the ${active} page`);
      act(() => root!.unmount());
    }
    root = null;
  });

  it('leaves a business with every tab', async () => {
    await show(<ProjectsShell active="vision" nodeId="shop" client={{ loadNodes }}><p>the vision</p></ProjectsShell>);
    expect(tabs()).toEqual(['Businesses', 'Data', 'Vision', 'Pro forma', 'Scorecard', 'Rocks', 'To-dos', 'Issues', 'Meeting', 'Files']);
    expect(host.textContent).toContain('the vision');
  });

  it('is listed with what it keeps and opens on its scorecard', async () => {
    const client: ProjectsClient = { loadNodes, createNode: vi.fn(), updateNode: vi.fn(), archiveNode: vi.fn(), restoreNode: vi.fn() };
    await show(<Projects client={client} />);
    const link = [...host.querySelectorAll<HTMLAnchorElement>('a.ven-node-name')].find(a => a.textContent === 'Fitness')!;
    expect(link.getAttribute('href')).toBe('/projects/me/scorecard');
    expect(link.closest('li')!.textContent).toContain('Personal project');
    expect(link.closest('li')!.textContent).toContain('Scorecard, issues, to-dos and files');
  });

  it('is made with no parent and no fiscal year to choose', async () => {
    const createNode = vi.fn(async () => node('new', 'Reading'));
    const client: ProjectsClient = { loadNodes, createNode, updateNode: vi.fn(), archiveNode: vi.fn(), restoreNode: vi.fn() };
    await show(<Projects client={client} />);
    await act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === 'Add a business')!.click(); });
    const kind = host.querySelector<HTMLSelectElement>('select[id$="-kind"]')!;
    await act(async () => { kind.value = 'personal'; kind.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(host.querySelector('select[id$="-parent"]')).toBeNull();
    expect(host.querySelector('select[id$="-fy"]')).toBeNull();
    expect(host.textContent).toContain('A personal project stands on its own');
    expect(host.textContent).toContain('a scorecard, issues, to-dos and files');
    const name = host.querySelector<HTMLInputElement>('input[id$="-name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Reading');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { host.querySelector<HTMLFormElement>('form.ven-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(createNode).toHaveBeenCalledWith(expect.objectContaining({ name: 'Reading', kind: 'personal', parentId: null }));
  });
});
