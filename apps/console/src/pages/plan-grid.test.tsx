// @vitest-environment happy-dom
// The whole-budget grid used as a person uses it: type changes, copying an amount forward, adding months, net worth.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlanGrid } from './PlanGrid.js';
import { createBudgetClient } from './budget-data.js';
import type { FullPlan } from './budget-utils.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cell = (cents: number | null) => ({ cents, own: true });
const plan: FullPlan = {
  months: ['2031-03', '2031-04', '2031-05'], truncated: false,
  categories: [
    { categoryId: 'pay', name: 'Pay', kind: 'income', amounts: [cell(500000), cell(500000), cell(500000)] },
    { categoryId: 'rent', name: 'Rent', kind: 'expense', amounts: [cell(200000), cell(null), cell(210000)] },
  ],
  projection: {
    today: { netWorthCents: 1000000, assetsCents: 1000000, debtsCents: 0 }, leftOut: 0,
    months: [{ month: '2031-04', incomeCents: 500000, expenseCents: 0, changeCents: 500000, netWorthCents: 1500000, empty: false }],
  },
};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

function show(props: Partial<Parameters<typeof PlanGrid>[0]> = {}) {
  const onFill = vi.fn(); const onType = vi.fn(); const onAddMonths = vi.fn(); const onSet = vi.fn();
  const all = { plan, current: '2031-04', onSet, onType, onFill, onAddMonths, ...props };
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<PlanGrid {...all} />));
  const rerender = (next: Partial<Parameters<typeof PlanGrid>[0]>) => act(() => root!.render(<PlanGrid {...all} {...next} />));
  const button = (text: string | RegExp) => [...host.querySelectorAll('button')].find(b => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')));
  const click = (text: string | RegExp) => act(() => { button(text)!.click(); });
  const select = (label: string) => act(() => { host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.focus(); });
  return { host, rerender, button, click, select, onFill, onType, onAddMonths, onSet };
}
const monthName = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, 1)).toLocaleDateString(undefined, { year: 'numeric', month: 'long', timeZone: 'UTC' });

const shortMonth = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1, 1)).toLocaleDateString(undefined, { year: 'numeric', month: 'short', timeZone: 'UTC' });

describe('PlanGrid net worth for this month', () => {
  const thisMonth = { month: '2031-04', incomeCents: 20000, expenseCents: 70000, changeCents: -50000, netWorthCents: 950000, transactions: 4, uncategorised: 0 };
  const from = (over: Partial<typeof thisMonth> = {}, months = [{ month: '2031-05', incomeCents: 500000, expenseCents: 210000, changeCents: 240000, netWorthCents: 1240000, empty: false }]) =>
    ({ ...plan, projection: { ...plan.projection!, thisMonth: { ...thisMonth, ...over }, months } });
  const row = (host: HTMLElement, name: string) => [...host.querySelectorAll('tfoot tr')].find(r => r.querySelector('th')!.textContent === name)!;

  const texts = (host: HTMLElement, name: string) => [...row(host, name).querySelectorAll('td')].map(td => td.textContent);

  it('opens this month at today’s net worth, adds what is still to come, and carries each end into the next month', () => {
    const { host } = show({ plan: from() });
    expect(texts(host, 'Net worth at beginning of month')).toEqual(['—', '10,000', '9,500']);
    expect(texts(host, 'Income less expenses')).toEqual(['—', '-500', '2,900']);
    expect(texts(host, 'Net worth at month end')).toEqual(['—', '9,500', '12,400']);
    expect(row(host, 'Net worth at beginning of month').querySelectorAll('td')[1]!.title).toBe('Net worth today');
    expect(row(host, 'Income less expenses').querySelectorAll('td')[1]!.title).toBe('Still to come this month: $200.00 in, $700.00 out');
    expect(host.textContent).toContain('budgeted income not yet received');
    expect(host.textContent).not.toContain('counted twice');
  });

  it('shows it when this is the last month, and says why it may be off', () => {
    const { host, rerender } = show({ plan: from({ uncategorised: 2 }, []) });
    expect(host.textContent).toContain('projected $9,500.00');
    expect(row(host, 'Net worth at month end').textContent).toContain('9,500');
    expect(host.textContent).toContain('2 transactions this month have no category, so amounts may be counted twice.');
    rerender({ plan: from({ transactions: 0 }) });
    expect(host.textContent).toContain('No transactions for this month yet');
  });
});

describe('PlanGrid', () => {
  it('shows amounts plainly in their boxes, and saves one typed with or without commas', () => {
    const { host, onSet } = show();
    const box = host.querySelector<HTMLInputElement>(`input[aria-label="Rent, ${monthName('2031-03')}"]`)!;
    expect(box.value).toBe('2,000');
    const leave = (value: string) => act(() => { box.focus(); box.value = value; box.blur(); });
    leave('2000.00');
    expect(onSet).not.toHaveBeenCalled();                                 // the same amount
    leave('2,150.5');
    expect(onSet).toHaveBeenCalledWith('rent', '2031-03', 215050);
  });

  it('folds a section to its total, which still counts, and offers nothing on what is folded away', () => {
    const { host, select, button } = show();
    select(`Rent, ${monthName('2031-03')}`);
    expect(button(/^Copy Rent/)).toBeDefined();
    const fold = () => host.querySelector<HTMLButtonElement>('button[aria-label$="expenses categories"]')!;
    act(() => fold().click());
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector(`input[aria-label="Rent, ${monthName('2031-03')}"]`)).toBeNull();
    expect(button(/^Copy/)).toBeUndefined();
    const row = [...host.querySelectorAll('tr')].find(tr => tr.querySelector('th')?.textContent === 'Total expenses')!;
    expect([...row.querySelectorAll('td')].map(td => td.textContent)).toEqual(['2,000', '0', '2,100']);
    act(() => fold().click());
    expect(host.querySelector(`input[aria-label="Rent, ${monthName('2031-03')}"]`)).not.toBeNull();
  });

  it('shows the pickers only when asked', () => {
    const { host, click } = show();
    expect(host.querySelector('table')!.classList.contains('is-editing')).toBe(false);
    click('Edit categories');
    expect(host.querySelector('table')!.classList.contains('is-editing')).toBe(true);
  });

  it('marks this month and shows net worth under the months, with a dash where none is projected', () => {
    const { host } = show();
    const current = host.querySelector('thead th[aria-current="date"]')!;
    expect(current.textContent).toBe(shortMonth('2031-04'));
    const worth = [...host.querySelectorAll('tfoot tr')].at(-1)!;
    expect([...worth.querySelectorAll('td')].map(td => td.textContent)).toEqual(['—', '15,000', '—']);
    expect(host.textContent).toContain('If the budget holds');
  });

  it('changes a category type in place', () => {
    const { host, onType } = show();
    const box = host.querySelector<HTMLSelectElement>('select[aria-label="Type of Rent"]')!;
    act(() => { box.value = 'savings'; box.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(onType).toHaveBeenCalledWith('rent', 'savings');
  });

  it('copies the selected amount to every later month, only after confirming', () => {
    const { host, click, select, button, onFill } = show();
    expect(host.textContent).toContain('select it first');
    select(`Rent, ${monthName('2031-03')}`);
    click(/^Copy Rent, \$2,000\.00, to the 2 later months$/);
    expect(onFill).not.toHaveBeenCalled();
    click('Keep');
    expect(onFill).not.toHaveBeenCalled();
    click(/^Copy Rent/);
    click('Replace');
    expect(onFill).toHaveBeenCalledWith('rent', ['2031-04', '2031-05'], 200000);
    expect(button('Replace')).toBeUndefined();
  });

  it('withdraws the question when another amount is selected, and waits for edits to be saved', () => {
    const { click, select, button, rerender, onFill } = show();
    select(`Rent, ${monthName('2031-03')}`);
    click(/^Copy Rent/);
    select(`Pay, ${monthName('2031-03')}`);
    expect(button('Replace')).toBeUndefined();
    click(/^Copy Pay/);
    rerender({ saving: true });
    expect(button('Replace')!.disabled).toBe(true);
    expect(onFill).not.toHaveBeenCalled();
  });

  it('offers no copy from an empty month or from the last one shown', () => {
    const { host, select, button } = show();
    select(`Rent, ${monthName('2031-04')}`);
    expect(host.textContent).toContain('has no amount');
    select(`Rent, ${monthName('2031-05')}`);
    expect(host.textContent).toContain('is the last month shown');
    expect(button(/^Copy/)).toBeUndefined();
  });

  it('adds later months, up to the most it can show', () => {
    const { click, button, rerender, onAddMonths } = show();
    click('Add a month');
    click('Add a year');
    expect(onAddMonths.mock.calls).toEqual([[1], [12]]);
    const long: FullPlan = { ...plan, months: Array.from({ length: 120 }, (_, i) => `${2031 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`) };
    rerender({ plan: long });
    expect(button('Add a month')!.disabled).toBe(true);
  });
});

describe('PlanGrid category editing', () => {
  const stored = (id: string, name: string, transactionCount: number) =>
    ({ id, name, kind: 'expense' as const, monthlyCents: null, rollover: false, archived: false, transactionCount });
  const details = [stored('pay', 'Pay', 3), stored('rent', 'Rent', 0)];
  const box = (host: HTMLElement) => host.querySelector<HTMLInputElement>('input[aria-label="Name of Rent"]')!;
  const leave = (input: HTMLInputElement, value: string) => act(() => { input.focus(); input.value = value; input.blur(); });

  it('offers nothing that changes a category until asked', () => {
    const { host, click } = show({ details, onRename: vi.fn(), onRetire: vi.fn() });
    expect(box(host)).toBeNull();
    expect(host.querySelector('button[aria-label="Delete Rent"]')).toBeNull();
    click('Edit categories');
    expect(box(host).value).toBe('Rent');
    expect(host.querySelector('button[aria-label="Delete Rent"]')).not.toBeNull();
    click('Edit categories');
    expect(box(host)).toBeNull();
  });

  it('renames a category, but not to nothing or to a name already used', () => {
    const onRename = vi.fn();
    const { host, click } = show({ onRename });
    click('Edit categories');
    leave(box(host), '   ');
    expect(box(host).value).toBe('Rent');
    leave(box(host), 'pay');
    expect(host.textContent).toContain('already exists');
    expect(box(host).getAttribute('aria-invalid')).toBe('true');
    expect(onRename).not.toHaveBeenCalled();
    leave(box(host), '  Housing ');
    expect(onRename.mock.calls).toEqual([['rent', 'Housing']]);
    expect(host.textContent).not.toContain('already exists');
  });

  it('puts the name back on Escape', () => {
    const onRename = vi.fn();
    const { host, click } = show({ onRename });
    click('Edit categories');
    const input = box(host);
    act(() => { input.focus(); input.value = 'Other'; input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); input.blur(); });
    expect(input.value).toBe('Rent');
    expect(onRename).not.toHaveBeenCalled();
  });

  it('deletes an empty category and archives a used one, each only after confirming', () => {
    const onRetire = vi.fn();
    const { host, click } = show({ details, onRetire });
    click('Edit categories');
    const press = (label: string) => act(() => { host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(); });
    press('Delete Rent');
    expect(host.textContent).toContain('monthly amounts and comments are deleted too');
    click('Keep');
    expect(onRetire).not.toHaveBeenCalled();
    press('Delete Rent');
    click('Delete');
    press('Archive Pay');
    expect(host.textContent).toContain('Its 3 transactions keep it');
    click('Archive');
    expect(onRetire.mock.calls.map(c => c[0].id)).toEqual(['rent', 'pay']);
  });
});

describe('PlanGrid labels', () => {
  const labels = [{ id: 'j', name: 'Joint', accounts: 0, categories: 1 }, { id: 'm', name: 'Mine', accounts: 0, categories: 1 }, { id: 'e', name: 'Empty', accounts: 0, categories: 0 }];
  const tagged: FullPlan = {
    ...plan,
    categories: [
      { ...plan.categories[0]!, labelId: 'm' },
      { ...plan.categories[1]!, labelId: 'j' },
      { categoryId: 'fun', name: 'Fun', kind: 'expense', labelId: null, amounts: [cell(1000), cell(1000), cell(1000)] },
    ],
  };
  const names = (host: HTMLElement) => [...host.querySelectorAll('tbody th[scope="row"].bud-name')].map(th => th.firstChild?.textContent);
  const row = (host: HTMLElement, title: string) => [...host.querySelectorAll('tr')].find(tr => tr.querySelector('th')?.textContent === title);
  const cells = (host: HTMLElement, title: string) => [...row(host, title)!.querySelectorAll('td')].map(td => td.textContent);

  it('puts a label on a category, or takes it off', () => {
    const onLabel = vi.fn();
    const { host } = show({ plan: tagged, labels, onLabel });
    const box = host.querySelector<HTMLSelectElement>('select[aria-label="Label of Rent"]')!;
    expect(box.value).toBe('j');
    act(() => { box.value = 'm'; box.dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => { box.value = ''; box.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(onLabel.mock.calls).toEqual([['rent', 'm'], ['rent', null]]);
  });

  it('shows and adds up only the categories of the labels pressed, without projected net worth', () => {
    const { host, click } = show({ plan: tagged, labels });
    expect(names(host)).toEqual(['Pay', 'Rent', 'Fun']);
    click('Joint');
    expect(names(host)).toEqual(['Rent']);
    expect(cells(host, 'Total expenses')).toEqual(['2,000', '0', '2,100']);
    expect(cells(host, 'Left over')).toEqual(['-2,000', '0', '-2,100']);
    // April is the one month projected.
    expect(cells(host, 'Income less expenses')).toEqual(['—', '0', '—']);
    expect(host.textContent).not.toContain('Net worth at month end');
    expect(host.textContent).not.toContain('Net worth today');
    click('Mine');                                                         // either label
    expect(names(host)).toEqual(['Pay', 'Rent']);
    expect(cells(host, 'Income less expenses')).toEqual(['—', '5,000', '—']);
    click('All');
    expect(names(host)).toEqual(['Pay', 'Rent', 'Fun']);
    expect(host.textContent).toContain('Net worth at month end');
  });

  it('never copies forward into a category that is filtered away', () => {
    const { host, click, select, button } = show({ plan: tagged, labels });
    select(`Rent, ${monthName('2031-03')}`);
    expect(button(/^Copy Rent/)).toBeDefined();
    click('Mine');
    expect(button(/^Copy/)).toBeUndefined();
    expect(host.textContent).toContain('select it first');
  });

  it('says when nothing matches, and forgets a label that was deleted', () => {
    const { host, click, rerender } = show({ plan: tagged, labels });
    click('Empty');
    expect(host.textContent).toContain('No categories have that label');
    expect(host.querySelector('table')).toBeNull();
    rerender({ labels: labels.slice(0, 2) });
    expect(names(host)).toEqual(['Pay', 'Rent', 'Fun']);
  });
});

describe('budget client, grid edits', () => {
  it('asks for later months, sets several at once and changes a type alone', async () => {
    const seen: Array<{ path: string; method: string; body?: string }> = [];
    const client = createBudgetClient(async (path, init) => {
      seen.push({ path, method: init?.method ?? 'GET', body: init?.body as string | undefined });
      return new Response(JSON.stringify({ categories: [], transactions: [] }));
    });
    await client.loadBudgets('2031-05', '2032-01');
    expect(seen.map(s => s.path)).toContain('/api/budget/plan?all=1&from=2031-05&through=2032-01');
    seen.length = 0;
    await client.setMonthAmounts('a', ['2031-04', '2031-05'], 900);
    await client.setKind('a', 'savings');
    await client.renameCategory('a', 'Housing');
    expect(seen).toEqual([
      { path: '/api/budget/categories/a/months', method: 'PUT', body: '{"months":["2031-04","2031-05"],"cents":900}' },
      { path: '/api/budget/categories/a', method: 'PATCH', body: '{"kind":"savings"}' },
      { path: '/api/budget/categories/a', method: 'PATCH', body: '{"name":"Housing"}' },
    ]);
  });
});
