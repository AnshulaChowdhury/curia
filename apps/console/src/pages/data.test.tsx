// @vitest-environment happy-dom
// The data sources page: setting a source up, whether the last reading worked, and reading now or filling in past weeks.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, className, children }: { to: string; className?: string; children: ReactNode }) => <a className={className} href={to}>{children}</a>,
  useParams: () => ({}),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));

import { Data, type DataPageClient } from './DataPage.js';
import type { Run, Source, SourceOptions, Sources } from './metrics-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = (over: Partial<Source> = {}): Source => ({
  id: 's1', kind: 'quickbooks', name: 'QuickBooks', enabled: true, lastSuccessAt: '2031-04-06T10:00:00Z', lastError: null, consecutiveFailures: 0,
  nextAttemptAt: '2031-04-07T10:00:00Z', measurables: 2, createdAt: '2031-01-01T00:00:00Z', ...over,
});
const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1', sourceId: 's1', trigger: 'schedule', status: 'ok', windowStart: '2031-03-03', windowEnd: '2031-04-07', startedAt: '2031-04-06T10:00:00Z',
  finishedAt: '2031-04-06T10:01:00Z', measurables: 2, pointsWritten: 12, error: null, ...over,
});
const options: SourceOptions = { connected: true, message: null, currency: 'CAD', choices: { location: [{ id: '1', name: 'North' }, { id: '2', name: 'South' }], class: [{ id: '7', name: 'App' }] } };

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined;
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const choose = (el: HTMLSelectElement, value: string) => act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  return { host, button, click, choose };
}

function client(sources: Sources, over: Partial<DataPageClient> = {}, runs: Run[] = [run()], opts: SourceOptions = options): DataPageClient {
  return {
    loadSources: vi.fn(async () => ({ state: 'ok' as const, data: sources })),
    createSource: vi.fn(async () => source()), updateSource: vi.fn(async () => source({ enabled: false })),
    loadOptions: vi.fn(async () => ({ state: 'ok' as const, data: opts })),
    loadRuns: vi.fn(async () => ({ state: 'ok' as const, data: runs })),
    runSource: vi.fn(async () => run({ status: 'running', trigger: 'manual' })), ...over,
  };
}
const set = (over: Partial<Sources> = {}): Sources => ({ sources: [source()], measures: { quickbooks: [] }, available: ['quickbooks'], ...over });

describe('Data', () => {
  it('offers to set a source up when one is available and none exists', async () => {
    const c = client(set({ sources: [] }));
    const { host, button, click } = await show(<Data client={c} />);
    expect(host.textContent).toContain('No source is set up yet');
    await click(button('Set up QuickBooks')!);
    expect(c.createSource).toHaveBeenCalledWith('quickbooks');
    expect(host.textContent).toContain('QuickBooks is set up.');
  });

  it('says so when no source is available on this installation', async () => {
    const { host, button } = await show(<Data client={client(set({ sources: [], available: [] }))} />);
    expect(host.textContent).toContain('No data source is available');
    expect(button('Set up QuickBooks')).toBeUndefined();
  });

  it('shows a source with when it was last read, what it can be asked about, and its recent readings', async () => {
    const { host } = await show(<Data client={client(set())} />);
    expect(host.textContent).toContain('2 measurables read from it.');
    expect(host.textContent).toContain('Connected, in CAD. 2 locations and 1 classes can be chosen');
    expect(host.textContent).toContain('scheduled');
    expect(host.textContent).toContain('Done: 12 numbers for 2 measurables');
  });

  it('shows why the last reading failed, and why QuickBooks is not connected', async () => {
    const failed = client(set({ sources: [source({ lastError: 'QuickBooks said no', consecutiveFailures: 3 })] }), {}, [run({ status: 'failed', error: 'QuickBooks said no' })],
      { connected: false, message: 'QuickBooks is not connected. Press Connect on the API connections page.', currency: null, choices: {} });
    const { host } = await show(<Data client={failed} />);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('The last reading failed: QuickBooks said no (3 times running)');
    expect(host.textContent).toContain('QuickBooks is not connected. Press Connect');
    expect(host.textContent).toContain('Failed: QuickBooks said no');
  });

  it('reads now, fills in the weeks chosen, and switches off and on', async () => {
    let runs = [run()];
    const c = client(set(), { loadRuns: vi.fn(async () => ({ state: 'ok' as const, data: runs })), runSource: vi.fn(async () => { runs = [run({ status: 'running', trigger: 'manual' }), ...runs]; return runs[0]!; }) });
    const { host, button, click, choose } = await show(<Data client={c} />);
    await click(button('Read now')!);
    expect(c.runSource).toHaveBeenLastCalledWith('s1');
    expect(button('Read now')!.disabled).toBe(true); // a reading is going on
    await choose(host.querySelector<HTMLSelectElement>('#bf-s1')!, '104');
    expect(button('Fill in')!.disabled).toBe(true);
    const idle = client(set());
    act(() => root?.unmount()); document.body.innerHTML = '';
    const again = await show(<Data client={idle} />);
    await again.choose(again.host.querySelector<HTMLSelectElement>('#bf-s1')!, '104');
    await again.click(again.button('Fill in')!);
    expect(idle.runSource).toHaveBeenLastCalledWith('s1', 104);
    await again.click(again.button('Switch off')!);
    expect(idle.updateSource).toHaveBeenCalledWith('s1', { enabled: false });
  });

  it('says what the server refused with', async () => {
    const c = client(set(), { runSource: vi.fn(async () => { throw new Error('It is already being read. Try again when it has finished.'); }) });
    const { host, button, click } = await show(<Data client={c} />);
    await click(button('Read now')!);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('already being read');
  });
});
