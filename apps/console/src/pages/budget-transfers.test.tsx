// @vitest-environment happy-dom
// Transfers and savings on the budget screens. The server is faked: these test what is shown and what is asked for.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewList, type Transfers } from './ReconcilePanel.js';
import { Categorize, type CategorizeClient } from './BudgetCategorizePage.js';
import { SavingsPanel } from './BudgetDashboard.js';
import { SavingsRow, useSavingsAccounts, type SavingsClient } from './SavingsAccounts.js';
import { createBudgetClient, type DashboardData } from './budget-data.js';
import type { BudgetCategory, BudgetTxn } from './budget-utils.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

const categories = [{ id: 'food', name: 'Food', kind: 'expense', monthlyCents: null, rollover: false, sortOrder: 0, archived: false, transactionCount: 0 }] as unknown as BudgetCategory[];
const txn = (id: string, over: Partial<BudgetTxn> = {}): BudgetTxn =>
  ({ id, account: 'Invented Chequing', date: '2031-03-02', payee: `Invented ${id}`, description: '', amountCents: -5000, categoryId: null, source: null, ...over });
const side = { id: 'in', account: 'Invented Savings', date: '2031-03-03', amountCents: 5000 };

async function show(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  const button = (label: string) => {
    const found = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label || b.textContent === label);
    if (!found) throw new Error(`no button ${label}`);
    return found;
  };
  const click = async (label: string) => { await act(async () => { button(label).click(); }); };
  const select = async (label: string, value: string) => {
    const box = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(box, value);
      box.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  /** Picks an option of a type-to-narrow box. */
  const pick = async (label: string, name: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`)!;
    await act(async () => { input.focus(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  };
  return { host, button, click, select, pick };
}

const transfers = (over: Partial<Transfers> = {}): Transfers => ({
  accounts: ['Invented Chequing', 'Invented Savings'], suggestions: [], loadMatches: vi.fn(async () => [side]),
  onLabel: vi.fn(), onRemove: vi.fn(), onConfirm: vi.fn(), ...over,
});

describe('labelling a transfer', () => {
  it('asks for the other account, offers the matching side, and labels both', async () => {
    const t = transfers();
    const onCategorise = vi.fn();
    const { host, click, select, pick } = await show(<ReviewList busy={false} categories={categories} onCategorise={onCategorise} transfers={t} txns={[txn('out')]} />);
    await pick('Category for Invented out on 2031-03-02', 'Transfer');
    const label = 'Transfer to, for Invented out on 2031-03-02';
    const names = [...host.querySelectorAll(`select[aria-label="${label}"] option`)].map(o => o.textContent);
    expect(names).toEqual(['Choose an account…', 'Invented Savings', 'Outside these accounts']);      // never its own account
    await select(label, 'a:Invented Savings');
    expect(t.loadMatches).toHaveBeenCalledWith('out', 'Invented Savings');
    expect(host.textContent).toContain('$50.00 on 2031-03-03');
    await click('Label transfer');
    expect(t.onLabel).toHaveBeenCalledWith('out', { account: 'Invented Savings', peerId: 'in' });
    expect(onCategorise).not.toHaveBeenCalled();
  });

  it('labels one side alone for outside, and sends nothing when cancelled', async () => {
    const t = transfers({ loadMatches: vi.fn(async () => []) });
    const { click, select, pick } = await show(<ReviewList busy={false} categories={categories} onCategorise={() => {}} transfers={t} txns={[txn('pay', { amountCents: 900 })]} />);
    await pick('Category for Invented pay on 2031-03-02', 'Transfer');
    await click('Cancel');
    expect(t.onLabel).not.toHaveBeenCalled();
    await pick('Category for Invented pay on 2031-03-02', 'Transfer');
    await select('Transfer from, for Invented pay on 2031-03-02', 'Outside these accounts');
    await click('Label transfer');
    expect(t.onLabel).toHaveBeenCalledWith('pay', { account: null, peerId: null });
    expect(t.loadMatches).not.toHaveBeenCalled();
  });

  it('confirms suggestions one or all at once, a pair counting once, and keeps them out of the guesses', async () => {
    const peer = { id: 'out', account: 'Invented Chequing', date: '2031-03-02', amountCents: -5000 };
    const t = transfers({ suggestions: [
      { transactionId: 'out', account: 'Invented Savings', peer: side }, { transactionId: 'in', account: 'Invented Chequing', peer },
      { transactionId: 'plan', account: null, peer: null },
    ] });
    const onApprove = vi.fn();
    const { host, click } = await show(<ReviewList busy={false} categories={categories} onCategorise={() => {}} onApprove={onApprove} transfers={t} txns={[
      txn('out', { source: 'agent_guess', categoryId: 'food' }), txn('in', { account: 'Invented Savings', amountCents: 5000 }), txn('plan'),
      txn('g1', { source: 'agent_guess', categoryId: 'food' }), txn('g2', { source: 'agent_guess', categoryId: 'food' }),
    ]} />);
    expect(host.textContent).toContain('Transfer to Invented Savings? Matches $50.00 on 2031-03-03.');
    await click('Confirm the transfer for Invented plan on 2031-03-02');
    expect(t.onConfirm).toHaveBeenLastCalledWith([{ id: 'plan', account: null, peerId: null }]);
    await click('Confirm all 2 transfers shown');
    expect(t.onConfirm).toHaveBeenLastCalledWith([{ id: 'out', account: 'Invented Savings', peerId: 'in' }, { id: 'plan', account: null, peerId: null }]);
    await click('Approve all 2 guesses shown');
    expect(onApprove.mock.calls[0]![0].map((i: { id: string }) => i.id)).toEqual(['g1', 'g2']);
  });

  it('shows what is labelled, removes it, and changes it to a category without making a rule', async () => {
    const t = transfers();
    const onCategorise = vi.fn();
    const { host, click, pick } = await show(<ReviewList busy={false} categories={categories} onCategorise={onCategorise} transfers={t}
      txns={[txn('done', { transfer: { account: 'Invented Savings', peerId: 'in' }, remember: true })]} />);
    expect(host.textContent).toContain('Transfer to Invented Savings');
    expect(host.textContent).not.toContain('Remember');
    await click('Remove the transfer label from Invented done on 2031-03-02');
    expect(t.onRemove).toHaveBeenCalledWith('done');
    await pick('Category for Invented done on 2031-03-02', 'Food');
    expect(onCategorise).toHaveBeenCalledWith('done', 'food', false);
  });

  it('lists every transaction of the month when asked, and says why a label was refused', async () => {
    const client: CategorizeClient = {
      loadReview: vi.fn(async (month: string, allMonths: boolean, everything?: boolean) => ({ state: 'ok' as const, data: {
        month, allMonths, everything: everything ?? false, categories, review: [txn('Shop')],
        transfers: { accounts: [], suggestions: [{ transactionId: 'Shop', account: null, peer: null }] },
      } })),
      approve: vi.fn(), suggest: vi.fn(),
      confirmTransfers: vi.fn(async () => { throw new Error('That is on submitted expense report #3: reopen it first'); }),
    };
    const { host, click } = await show(<Categorize search="?month=2031-03" client={client} />);
    await click('Confirm the transfer for Invented Shop on 2031-03-02');
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('expense report #3');
    const toggle = [...host.querySelectorAll('label')].find(l => l.textContent === 'All transactions')!.querySelector('input')!;
    await act(async () => { toggle.click(); });
    expect(client.loadReview).toHaveBeenLastCalledWith('2031-03', false, true);
    expect(host.textContent).toContain('All transactions');
    expect(host.textContent).not.toContain('Categorize with AI');
  });

  it('asks for a month of everything without the waiting filter', async () => {
    const seen: string[] = [];
    const client = createBudgetClient(async path => {
      seen.push(path);
      return new Response(JSON.stringify(path.includes('transactions') ? { transactions: [] } : path.includes('transfers') ? { accounts: [], suggestions: [] } : { categories: [] }));
    });
    await client.loadReview('2031-03', true, true);
    expect(seen).toContain('/api/budget/transactions?month=2031-03&limit=500');
    expect(seen).toContain('/api/budget/transfers?month=2031-03');
    seen.length = 0;
    await client.loadReview('2031-03', true);
    expect(seen).toContain('/api/budget/transactions?needsReview=true&limit=500');
    expect(seen).toContain('/api/budget/transfers');
  });
});

describe('savings', () => {
  it('adds, marks and removes the accounts of a savings category', async () => {
    const client: SavingsClient = {
      savingsAccounts: vi.fn(async () => [
        { account: 'Invented Retirement', categoryId: 'save', insideOnly: false }, { account: 'Invented Savings', categoryId: null, insideOnly: false },
        { account: 'Invented Taken', categoryId: 'other', insideOnly: false },
      ]),
      setSavingsAccount: vi.fn(async () => {}),
    };
    function Row() {
      const savings = useSavingsAccounts((_what, change) => { void change(); }, client);
      return <table><tbody><SavingsRow savings={savings} categoryId="save" name="Retirement" columns={6} /></tbody></table>;
    }
    const { host, click, select } = await show(<Row />);
    expect([...host.querySelectorAll('select option')].map(o => o.textContent)).toEqual(['Add an account…', 'Invented Savings']);
    await select('Add an account to Retirement', 'Invented Savings');
    expect(client.setSavingsAccount).toHaveBeenLastCalledWith('Invented Savings', 'save', false);
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    expect(client.setSavingsAccount).toHaveBeenLastCalledWith('Invented Retirement', 'save', true);
    await click('Stop counting Invented Retirement towards Retirement');
    expect(client.setSavingsAccount).toHaveBeenLastCalledWith('Invented Retirement', null, false);
  });

  it('ticks at once, and goes back to what is stored when the change is refused', async () => {
    let finish: () => void = () => {};
    const client: SavingsClient = {
      savingsAccounts: vi.fn(async () => [{ account: 'Invented Retirement', categoryId: 'save', insideOnly: false }]),
      setSavingsAccount: vi.fn(() => new Promise<void>((_ok, refuse) => { finish = () => refuse(new Error('refused')); })),
    };
    function Row() {
      const savings = useSavingsAccounts((_what, change) => { void change().catch(() => {}); }, client);
      return <table><tbody><SavingsRow savings={savings} categoryId="save" name="Retirement" columns={6} /></tbody></table>;
    }
    const { host } = await show(<Row />);
    const box = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => { box().click(); });
    expect(box().checked).toBe(true);
    await act(async () => { finish(); });
    expect(box().checked).toBe(false);
  });

  it('shows saved against planned, for the month and the year, and nothing without savings categories', async () => {
    const row = { categoryId: 'save', name: 'Retirement', accounts: ['Invented Retirement'], plannedCents: 100_000, savedCents: 25_000, yearPlannedCents: 300_000, yearSavedCents: 325_000 };
    const data = (categoriesShown: unknown[]) => ({ savings: { month: '2031-03', categories: categoriesShown } }) as unknown as DashboardData;
    const { host } = await show(<SavingsPanel data={data([row])} />);
    expect(host.textContent).toContain('$250.00 of $1,000.00 planned');
    expect(host.textContent).toContain('This year: $3,250.00 of $3,000.00 planned. Counts Invented Retirement.');
    expect(host.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('25');
    await act(async () => { root!.render(<SavingsPanel data={data([])} />); });
    expect(host.textContent).toBe('');
  });
});
