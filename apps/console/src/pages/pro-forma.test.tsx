// @vitest-environment happy-dom
// A business's Pro forma tab as the owner uses it (ADR-099): reading the statements by year and by month, the checks,
// how the model compares with an uploaded pro forma, writing and adopting a draft, and keeping the workbook.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, className, children }: { to: string; params?: Record<string, string>; className?: string; children: ReactNode }) => (
    <a className={className} href={Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to)}>{children}</a>
  ),
  useParams: () => ({ nodeId: 'n1' }),
}));
vi.mock('../components/Sidebar.js', () => ({ Sidebar: () => <nav aria-label="Main" /> }));
vi.mock('../components/Topbar.js', () => ({ Topbar: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTheme.js', () => ({ useTheme: () => ['light', () => undefined] }));
vi.mock('./chat/ProjectsAssistant.js', () => ({ ProjectsAssistant: ({ children }: { children: (v: number) => ReactNode }) => <>{children(0)}</> }));

import { ProForma, money } from './ProFormaPage.js';
import type { PeriodLines, ProFormaVersion, ProFormaView } from './pro-forma-data.js';
import type { VentureNode } from './venture-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const node: VentureNode = { id: 'n1', parentId: null, name: 'Moonray Coffee', kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false };
const zero = Object.fromEntries(['revenue', 'cogs', 'grossProfit', 'payroll', 'expenses', 'ebitda', 'depreciation', 'ebit', 'interest', 'pretax', 'tax', 'netIncome',
  'changeReceivables', 'changeInventory', 'changePayables', 'operating', 'capex', 'investing', 'equityIn', 'loansIn', 'loansRepaid', 'financing', 'netCash', 'cashStart', 'cashEnd',
  'cash', 'receivables', 'inventory', 'fixedAssets', 'totalAssets', 'payables', 'debt', 'totalLiabilities', 'equity', 'totalLiabilitiesAndEquity'].map(k => [k, 0])) as unknown as Omit<PeriodLines, 'period'>;
const period = (p: string, over: Partial<PeriodLines> = {}): PeriodLines => ({ ...zero, period: p, ...over });
const version = (over: Partial<ProFormaVersion> = {}): ProFormaVersion => ({
  version: 1, status: 'current', origin: 'typed', revision: 1, adoptedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', targets: [], calibration: null,
  assumptions: { startMonth: '2027-01', years: 3, currency: 'USD', taxRatePct: 25, opening: { cash: 50000 }, revenue: [], staff: [], expenses: [], capex: [], equity: [], loans: [], workingCapital: {} },
  statements: {
    currency: 'USD',
    years: [period('Year 1', { revenue: 240000000, netIncome: -1250000, cash: 3750000 }), period('Year 2', { revenue: 300000000 }), period('Year 3')],
    months: Array.from({ length: 36 }, (_, i) => period(`20${27 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, { revenue: (i + 1) * 100000 })),
    checks: { balanced: true, largestGapCents: 0, lowestCash: { period: '2027-04', cents: -500000 }, firstNegativeCash: '2027-03' },
  },
  ...over,
});

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

function client(view: ProFormaView, over: Record<string, unknown> = {}) {
  return {
    loadProForma: vi.fn(async () => ({ state: 'ok' as const, data: { proForma: view, nodes: [node] } })),
    saveDraft: vi.fn(async () => version({ status: 'draft' })), discardDraft: vi.fn(async () => {}), adopt: vi.fn(async () => version()),
    saveToFiles: vi.fn(async () => ({ fileId: 'f', filename: 'Moonray Coffee pro forma v1.xlsx', alreadyThere: false })),
    workbookHref: (id: string, v?: number) => `/api/ventures/nodes/${id}/pro-forma/workbook?version=${v}`, ...over,
  };
}
async function show(c: ReturnType<typeof client>) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<ProForma nodeId="n1" client={c} />); });
}
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
const click = (text: string) => act(async () => { button(text).click(); });
const table = (label: string) => host.querySelector(`table[aria-label="${label}"]`)!;

describe('the Pro forma tab', () => {
  it('writes money in whole units with negatives in brackets', () => {
    expect(money(240000000)).toBe('2,400,000');
    expect(money(-1250050)).toBe('(12,501)');
    expect(money(0)).toBe('0');
  });

  it('shows the three statements by year, and the checks', async () => {
    await show(client({ current: version(), draft: null, history: [{ version: 1, status: 'current', adoptedAt: null, origin: 'typed' }] }));
    expect(host.textContent).toContain('Version 1 is current.');
    expect([...table('Profit and loss').querySelectorAll('thead th')].map(t => t.textContent)).toEqual(['Profit and loss', 'Year 1', 'Year 2', 'Year 3']);
    expect(table('Profit and loss').querySelector('tbody tr')!.textContent).toBe('Revenue2,400,0003,000,0000');
    expect(table('Balance sheet')).not.toBeNull();
    expect(host.textContent).toContain('The balance sheet balances every month.');
    expect(host.textContent).toContain('Cash runs out in 2027-03; it is lowest in 2027-04 at (5,000).');
    expect(host.querySelector<HTMLAnchorElement>('a[download]')!.getAttribute('href')).toBe('/api/ventures/nodes/n1/pro-forma/workbook?version=1');
  });

  it('shows a year\'s months on asking', async () => {
    await show(client({ current: version(), draft: null, history: [] }));
    await click('By month');
    const year = host.querySelector<HTMLSelectElement>('select[aria-label="Year"]')!;
    await act(async () => { year.value = '1'; year.dispatchEvent(new Event('change', { bubbles: true })); });
    const heads = [...table('Cash flow').querySelectorAll('thead th')].map(t => t.textContent);
    expect(heads[1]).toBe('2028-01');
    expect(heads).toHaveLength(13);
  });

  it('shows how the model compares with an uploaded pro forma, flagging what is off', async () => {
    const calibrated = version({
      status: 'draft', origin: 'Read from pro-forma.xlsx by the Project Manager',
      calibration: { tolerancePct: 2, matched: 1, off: 1, results: [
        { metric: 'revenue', year: 1, valueCents: 240000000, modelCents: 240000000, diffPct: 0, matches: true, source: 'pro-forma.xlsx P&L!C5' },
        { metric: 'netIncome', year: 1, valueCents: 1000000, modelCents: -1250000, diffPct: -225, matches: false, source: 'pro-forma.xlsx P&L!C20' },
      ] },
    });
    await show(client({ current: null, draft: calibrated, history: [] }));
    expect(host.textContent).toContain('Read from pro-forma.xlsx by the Project Manager');
    expect(host.textContent).toContain('1 of 2 totals are more than 2% off.');
    const off = table('Calibration').querySelector('tr.pf-off')!;
    expect(off.textContent).toContain('Net income');
    expect(off.textContent).toContain('-225%');
    expect(off.textContent).toContain('pro-forma.xlsx P&L!C20');
    expect(host.querySelector('a[href="/chat?attach=1"]')).not.toBeNull();
  });

  it('writes a draft from the form, then adopts it', async () => {
    const c = client({ current: null, draft: null, history: [] });
    await show(c);
    expect(host.textContent).toContain('No pro forma yet.');
    await click('Write a draft');
    await click('Add revenue line');
    const name = host.querySelector<HTMLInputElement>('#pf-revenue-0-name')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Coffee');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { host.querySelector<HTMLFormElement>('form.pf-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(c.saveDraft).toHaveBeenCalledWith('n1', expect.objectContaining({ years: 3, revenue: [expect.objectContaining({ name: 'Coffee' })] }), [], null);
    expect(host.textContent).toContain('Draft saved.');
  });

  it('adopts a draft with the revision it shows, and keeps the workbook with the business\'s files', async () => {
    const c = client({ current: version(), draft: version({ version: 2, status: 'draft', revision: 3 }), history: [] });
    await show(c);
    await click('Adopt draft');
    expect(c.adopt).toHaveBeenCalledWith('n1', 3);
    await click('Save to Files');
    expect(c.saveToFiles).toHaveBeenCalledWith('n1');
    expect(host.textContent).toContain('Saved Moonray Coffee pro forma v1.xlsx to Files.');
  });

  it('shows the server\'s words when it refuses the assumptions', async () => {
    const c = client({ current: null, draft: null, history: [] }, { saveDraft: vi.fn(async () => { throw new Error('Revenue line 1 needs a name'); }) });
    await show(c);
    await click('Write a draft');
    await act(async () => { host.querySelector<HTMLFormElement>('form.pf-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(host.querySelector('form.pf-form [role="alert"]')!.textContent).toBe('Revenue line 1 needs a name');
  });
});
