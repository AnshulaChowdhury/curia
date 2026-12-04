// @vitest-environment happy-dom
// Splitting a transaction across categories on the Categorize tab (ADR-093). The server is faked: these test what is shown
// and what is sent.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewList, type Splits } from './ReconcilePanel.js';
import { Categorize, type CategorizeClient } from './BudgetCategorizePage.js';
import { createBudgetClient } from './budget-data.js';
import { centsByPercent, parsePercent, type BudgetCategory, type BudgetTxn } from './budget-utils.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

const category = (id: string, name: string, archived = false) =>
  ({ id, name, kind: 'expense', monthlyCents: null, rollover: false, sortOrder: 0, archived, transactionCount: 0 }) as unknown as BudgetCategory;
const categories = [category('food', 'Food'), category('home', 'Home'), category('fun', 'Fun'), category('old', 'Old', true)];
const txn = (id: string, over: Partial<BudgetTxn> = {}): BudgetTxn =>
  ({ id, account: 'Invented Chequing', date: '2031-03-02', payee: `Invented ${id}`, description: '', amountCents: -9000, categoryId: null, source: null, ...over });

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
  const type = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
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
  const status = () => host.querySelector('.bud-txsplit [role="status"]')?.textContent ?? '';
  return { host, button, click, type, select, pick, status };
}

const splits = (): Splits => ({ onSplit: vi.fn(), onUnsplit: vi.fn() });

describe('percentages to cents', () => {
  it('reads up to two decimals, above 0 and at most 100', () => {
    expect(['50', '33.33', '12.5%', '100', '0', '100.01', '1.234', 'x'].map(parsePercent)).toEqual([5000, 3333, 1250, 10000, null, null, null, null]);
  });

  it('rounds each share to the cent, the last taking what is left, only when they make 100%', () => {
    expect(centsByPercent(10000, [3333, 3333, 3334])).toEqual([3333, 3333, 3334]);
    expect(centsByPercent(1000, [3333, 3333, 3334])).toEqual([333, 333, 334]);
    expect(centsByPercent(999, [5000, 5000])).toEqual([500, 499]);
    expect(centsByPercent(1000, [5000, 4000])).toBeNull();
  });
});

describe('splitting a transaction', () => {
  it('splits by amount from the category box, saving only when the parts add up, with the transaction\'s sign', async () => {
    const s = splits();
    const onCategorise = vi.fn();
    const { pick, type, click, button, status, host } = await show(
      <ReviewList txns={[txn('Store', { categoryId: 'food', source: 'agent_guess' })]} categories={categories} busy={false} onCategorise={onCategorise} splits={s} />);
    await pick('Category for Invented Store on 2031-03-02', 'Split');
    expect(onCategorise).not.toHaveBeenCalled();
    // The guess starts the first part; an archived category is not offered.
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Category of part 1"]')!.value).toBe('Food');
    expect(button('Save split').disabled).toBe(true);

    await type('Amount of part 1', '60');
    await pick('Category of part 2', 'Food');
    await type('Amount of part 2', '40');
    expect(status()).toBe('$10.00 more than the amount');
    expect(host.textContent).toContain('Each category can be used once.');
    await pick('Category of part 2', 'Home');
    await type('Amount of part 2', '');
    await click('Put what is left in part 2');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Amount of part 2"]')!.value).toBe('30.00');
    expect(status()).toBe('All assigned');

    await click('Add part');
    await pick('Category of part 3', 'Fun');
    await type('Amount of part 3', '5');
    await type('Amount of part 2', '25');
    await type('Note on part 3', '  movie  ');
    await click('Save split');
    expect(s.onSplit).toHaveBeenCalledWith('Store', [
      { categoryId: 'food', amountCents: -6000, note: '' }, { categoryId: 'home', amountCents: -2500, note: '' }, { categoryId: 'fun', amountCents: -500, note: 'movie' },
    ]);
    // The editor closes once saved.
    expect(host.querySelector('.bud-txsplit')).toBeNull();
  });

  it('splits by percent, converting to cents with the rounding on the last part, and keeps what was typed when switching', async () => {
    const s = splits();
    const { pick, type, click, select, status, host } = await show(
      <ReviewList txns={[txn('Dinner', { amountCents: 1000 })]} categories={categories} busy={false} onCategorise={vi.fn()} splits={s} />);
    await pick('Category for Invented Dinner on 2031-03-02', 'Split');
    await pick('Category of part 1', 'Food');
    await type('Amount of part 1', '2.50');
    await select('Split Invented Dinner by', 'percent');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Percent of part 1"]')!.value).toBe('25');
    await type('Percent of part 1', '33.33');
    await pick('Category of part 2', 'Home');
    await type('Percent of part 2', '33.33');
    await click('Add part');
    await pick('Category of part 3', 'Fun');
    await click('Put what is left in part 3');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Percent of part 3"]')!.value).toBe('33.34');
    expect(status()).toBe('All assigned');
    await click('Save split');
    // Money in stays money in.
    expect(s.onSplit).toHaveBeenCalledWith('Dinner', [
      { categoryId: 'food', amountCents: 333, note: '' }, { categoryId: 'home', amountCents: 333, note: '' }, { categoryId: 'fun', amountCents: 334, note: '' },
    ]);
  });

  it('shows a split with its parts, edits it from what is stored, ends it, and sends nothing when cancelled', async () => {
    const s = splits();
    const onCategorise = vi.fn();
    const split = [{ categoryId: 'food', amountCents: -6000, note: 'groceries' }, { categoryId: 'home', amountCents: -3000, note: '' }];
    const { click, host, button, pick } = await show(
      <ReviewList txns={[txn('Store', { source: 'you', split })]} categories={categories} busy={false} onCategorise={onCategorise} splits={s} />);
    expect(host.textContent).toContain('Split · 2 categories');
    expect(host.querySelector('.bud-txsplit-parts')!.textContent).toBe('Food-$60.00groceriesHome-$30.00');
    // No rule is offered for a split one.
    expect(host.textContent).not.toContain('Remember');

    await click('Edit the split of Invented Store on 2031-03-02');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Amount of part 1"]')!.value).toBe('60.00');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Note on part 1"]')!.value).toBe('groceries');
    expect(button('Save split').disabled).toBe(false);
    await click('Cancel');
    expect(s.onSplit).not.toHaveBeenCalled();

    await click('Unsplit Invented Store on 2031-03-02');
    expect(s.onUnsplit).toHaveBeenCalledWith('Store');
    // One category for the whole of it ends the split, without making a rule.
    await pick('Category for Invented Store on 2031-03-02', 'Home');
    expect(onCategorise).toHaveBeenCalledWith('Store', 'home', false);
  });

  it('offers no split without a way to save one', async () => {
    const { host, pick } = await show(<ReviewList txns={[txn('Store')]} categories={categories} busy={false} onCategorise={vi.fn()} />);
    await pick('Category for Invented Store on 2031-03-02', 'Split');
    expect(host.querySelector('.bud-txsplit')).toBeNull();
  });

  it('saves through the page, reads the list again, and says why a split was refused', async () => {
    const client: CategorizeClient = {
      loadReview: vi.fn(async (month: string, allMonths: boolean, everything?: boolean) => ({ state: 'ok' as const, data: {
        month, allMonths, everything: everything ?? false, categories, review: [txn('Store', { amountCents: -200 })],
      } })),
      approve: vi.fn(), suggest: vi.fn(),
      split: vi.fn(async () => { throw new Error('That category is archived'); }),
      unsplit: vi.fn(async () => undefined),
    };
    const { pick, type, click, host } = await show(<Categorize search="?month=2031-03" client={client} />);
    const reads = vi.mocked(client.loadReview).mock.calls.length;
    await pick('Category for Invented Store on 2031-03-02', 'Split');
    await pick('Category of part 1', 'Food');
    await type('Amount of part 1', '1');
    await pick('Category of part 2', 'Home');
    await type('Amount of part 2', '1');
    await click('Save split');
    expect(client.split).toHaveBeenCalledWith('Store', [{ categoryId: 'food', amountCents: -100, note: '' }, { categoryId: 'home', amountCents: -100, note: '' }]);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('That category is archived');
    expect(vi.mocked(client.loadReview).mock.calls.length).toBe(reads + 1);
  });

  it('sends a split and its end to the server', async () => {
    const seen: Array<[string, string | undefined, unknown]> = [];
    const client = createBudgetClient(async (path, init) => {
      seen.push([path, init?.method, init?.body ? JSON.parse(String(init.body)) : undefined]);
      return new Response(JSON.stringify({ ok: true }));
    });
    const parts = [{ categoryId: 'food', amountCents: -100, note: '' }, { categoryId: 'home', amountCents: -100, note: '' }];
    await client.split('a b', parts);
    await client.unsplit('a b');
    expect(seen).toEqual([['/api/budget/transactions/a%20b/split', 'PUT', { parts }], ['/api/budget/transactions/a%20b/split', 'DELETE', undefined]]);
  });
});
