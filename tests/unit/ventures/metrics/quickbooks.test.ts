import { describe, expect, it, vi } from 'vitest';
import { QuickBooksConnector, QUICKBOOKS_MEASURES, groupTotal, hasNoData } from '../../../../src/ventures/metrics/quickbooks.js';
import type { Point } from '../../../../src/ventures/metrics/connector.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

/** A profit and loss report as QuickBooks lays it out, shortened. */
const pnl = (over: Record<string, string> = {}) => ({
  Header: { Option: [{ Name: 'NoReportData', Value: 'false' }] },
  Rows: { Row: [
    { group: 'Income', Rows: { Row: [{ ColData: [{ value: 'Sales' }, { value: '900' }] }] }, Summary: { ColData: [{ value: 'Total Income' }, { value: over['Income'] ?? '1000.50' }] } },
    { group: 'GrossProfit', Summary: { ColData: [{ value: 'Gross Profit' }, { value: over['GrossProfit'] ?? '600' }] } },
    { group: 'Expenses', Summary: { ColData: [{ value: 'Total Expenses' }, { value: over['Expenses'] ?? '250' }] } },
    { group: 'NetIncome', Summary: { ColData: [{ value: 'Net Income' }, { value: over['NetIncome'] ?? '350' }] } },
  ] },
});

function connector(api: (method: string, path: string, params: Record<string, string>) => unknown) {
  const qbo = { api: vi.fn(async (m: string, p: string, params: Record<string, string> = {}) => api(m, p, params)), status: vi.fn(async () => ({ configured: true, connected: true })) };
  const lists = { lists: vi.fn(async () => ({ connected: true, message: null, locations: [{ id: '1', name: 'North' }], classes: [{ id: '7', name: 'App' }] })) };
  return { qbo, lists, c: new QuickBooksConnector(qbo as never, lists as never, logger) };
}
const collect = async (c: QuickBooksConnector, requests: Parameters<QuickBooksConnector['collect']>[0], weeks: string[], today: string) => {
  const points: Point[] = [];
  await c.collect(requests, weeks, { today, signal: new AbortController().signal, emit: async p => { points.push(...p); } });
  return points;
};

describe('reading a report', () => {
  it('finds a group\'s total, even when nested, and says nothing when the group is not shown', () => {
    const nested = { Rows: { Row: [{ Rows: { Row: [{ group: 'Income', Summary: { ColData: [{ value: 'x' }, { value: '12.5' }] } }] } }] } };
    expect(groupTotal(nested, 'Income')).toBe(12.5);
    expect(groupTotal(pnl(), 'COGS')).toBeUndefined();
    expect(groupTotal({ Rows: { Row: [{ group: 'Income', Summary: { ColData: [{ value: 'x' }, { value: '' }] } }] } }, 'Income')).toBeNull();
    expect(groupTotal({ Rows: { Row: [{ group: 'Income', Summary: { ColData: [{ value: 'x' }, { value: 'n/a' }] } }] } }, 'Income')).toBeNull();
  });
  it('knows when QuickBooks says the range had no data', () => {
    expect(hasNoData({ Header: { Option: [{ Name: 'NoReportData', Value: 'true' }] } })).toBe(true);
    expect(hasNoData(pnl())).toBe(false);
  });
});

describe('validating a measure', () => {
  const { c } = connector(() => ({}));
  it('keeps only the choices the measure takes, as QuickBooks ids', () => {
    expect(c.validate('revenue', { location: '12', class: '7' })).toEqual({ location: '12', class: '7' });
    expect(c.validate('revenue', { location: '' })).toEqual({});
    expect(c.validate('revenue', undefined)).toEqual({});
  });
  it('refuses what is not offered', () => {
    expect(() => c.validate('headcount', {})).toThrow(VentureError);
    expect(() => c.validate('cash', { location: '1' })).toThrow('does not take');
    expect(() => c.validate('revenue', { location: "1' or 1=1" })).toThrow('QuickBooks id');
    expect(() => c.validate('revenue', [])).toThrow('object');
  });
  it('offers money measures, and balances are kept for the current week only', () => {
    expect(QUICKBOOKS_MEASURES.every(m => m.unit === 'currency' && m.summable)).toBe(true);
    expect(QUICKBOOKS_MEASURES.filter(m => m.captureOnly).map(m => m.key)).toEqual(['cash', 'receivable', 'payable']);
  });
});

describe('collecting weeks', () => {
  it('reads one report per week for each location and class, and fills every measure that shares them', async () => {
    const { qbo, c } = connector(() => pnl());
    const points = await collect(c, [
      { measurableId: 'a', measureKey: 'revenue', params: { location: '1' } },
      { measurableId: 'b', measureKey: 'net_income', params: { location: '1' } },
      { measurableId: 'c', measureKey: 'revenue', params: { location: '2' } },
    ], ['2031-03-03', '2031-03-10'], '2031-04-15');
    expect(qbo.api).toHaveBeenCalledTimes(4); // two weeks, two distinct locations
    const first = qbo.api.mock.calls[0]!;
    expect(first.slice(0, 2)).toEqual(['GET', 'reports/ProfitAndLoss']);
    expect(first[2]).toMatchObject({ start_date: '2031-03-03', end_date: '2031-03-09', accounting_method: 'Accrual', department: '1' });
    expect(first[2]).not.toHaveProperty('class');
    expect(points.filter(p => p.week === '2031-03-03').map(p => [p.measurableId, p.value])).toEqual([['a', 1000.5], ['b', 350], ['c', 1000.5]]);
  });
  it('hands each week over as it is read, so a late failure keeps the start', async () => {
    let calls = 0;
    const { c } = connector(() => { if (++calls === 2) throw new Error('boom'); return pnl(); });
    const emitted: Point[][] = [];
    await expect(c.collect([{ measurableId: 'a', measureKey: 'revenue', params: {} }], ['2031-03-03', '2031-03-10'], {
      today: '2031-04-15', signal: new AbortController().signal, emit: async p => { emitted.push(p); },
    })).rejects.toThrow('boom');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]![0]).toMatchObject({ week: '2031-03-03', value: 1000.5, state: 'ok' });
  });
  it('a group the report leaves out is zero for the range; a range with no data is missing, never zero', async () => {
    const quiet = connector(() => pnl());
    const zero = await collect(quiet.c, [{ measurableId: 'a', measureKey: 'cost_of_goods_sold', params: {} }], ['2031-03-03'], '2031-04-15');
    expect(zero[0]).toMatchObject({ value: 0, state: 'ok' });
    const none = connector(() => ({ Header: { Option: [{ Name: 'NoReportData', Value: 'true' }] } }));
    const missing = await collect(none.c, [{ measurableId: 'a', measureKey: 'revenue', params: {} }], ['2031-03-03'], '2031-04-15');
    expect(missing[0]).toMatchObject({ value: null, state: 'missing', provisional: false });
  });
  it('reads the week still open up to today and calls it partial; recent weeks can still change', async () => {
    const { qbo, c } = connector(() => pnl());
    const points = await collect(c, [{ measurableId: 'a', measureKey: 'revenue', params: {} }], ['2031-04-07', '2031-04-14'], '2031-04-16');
    expect(qbo.api.mock.calls[1]![2]).toMatchObject({ start_date: '2031-04-14', end_date: '2031-04-16' });
    expect(points.map(p => [p.week, p.state, p.provisional])).toEqual([['2031-04-07', 'ok', true], ['2031-04-14', 'partial', true]]);
    const old = await collect(connector(() => pnl()).c, [{ measurableId: 'a', measureKey: 'revenue', params: {} }], ['2031-01-06'], '2031-04-16');
    expect(old[0]).toMatchObject({ state: 'ok', provisional: false });
  });
  it('reads balances as of today for the current week only', async () => {
    const { qbo, c } = connector((_m, path) => (path === 'reports/BalanceSheet'
      ? { Rows: { Row: [{ group: 'BankAccounts', Summary: { ColData: [{ value: 'Total Bank' }, { value: '5200' }] } }] } } : pnl()));
    const points = await collect(c, [{ measurableId: 'x', measureKey: 'cash', params: {} }], ['2031-04-07', '2031-04-14'], '2031-04-16');
    expect(qbo.api.mock.calls.filter(call => call[1] === 'reports/BalanceSheet')).toHaveLength(1);
    expect(points).toEqual([{ measurableId: 'x', week: '2031-04-14', value: 5200, state: 'ok', provisional: false }]);
  });
  it('stops at once when asked to', async () => {
    const { qbo, c } = connector(() => pnl());
    const stop = new AbortController();
    stop.abort();
    await expect(c.collect([{ measurableId: 'a', measureKey: 'revenue', params: {} }], ['2031-03-03'], { today: '2031-04-15', signal: stop.signal, emit: async () => undefined })).rejects.toThrow();
    expect(qbo.api).not.toHaveBeenCalled();
  });
});

describe('discovering choices', () => {
  it('says why when QuickBooks is not connected, and otherwise offers locations, classes and the home currency', async () => {
    const off = new QuickBooksConnector({ status: async () => ({ configured: false, connected: false }), api: vi.fn() } as never, { lists: vi.fn() } as never, logger);
    expect(await off.discover()).toMatchObject({ connected: false, message: expect.stringContaining('not set up') });
    const { c } = connector((_m, _p) => ({ QueryResponse: { Preferences: [{ CurrencyPrefs: { HomeCurrency: { value: 'CAD' } } }] } }));
    expect(await c.discover()).toEqual({ connected: true, message: null, currency: 'CAD', choices: { location: [{ id: '1', name: 'North' }], class: [{ id: '7', name: 'App' }] } });
  });
});
