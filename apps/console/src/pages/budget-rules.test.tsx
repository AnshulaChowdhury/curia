// @vitest-environment happy-dom
// Approving categories and editing the rules, used as a person uses them.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RulesEditor, type RulesClient } from './BudgetRulesPage.js';
import { ReconcileSection, ReviewList } from './ReconcilePanel.js';
import { Categorize, type CategorizeClient } from './BudgetCategorizePage.js';
import { createBudgetClient } from './budget-data.js';
import { approvalNotice, suggestNotice, type BudgetCategory, type BudgetTxn } from './budget-utils.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const category = (id: string, name: string): BudgetCategory => ({ id, name, kind: 'expense', monthlyCents: null, rollover: false, archived: false, transactionCount: 0 });
const categories = [category('food', 'Food'), category('fun', 'Fun')];
const txn = (id: string, over: Partial<BudgetTxn> = {}): BudgetTxn =>
  ({ id, account: 'Card', date: '2031-03-02', payee: `Invented ${id}`, description: '', amountCents: -100, categoryId: null, source: null, remember: true, ...over });

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });
async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const box = (label: string) => host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
  /** Types a category's name into the searchable box and presses Enter, as a person would. */
  const choose = async (label: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`)!;
    await act(async () => { input.focus(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, categories.find(c => c.id === value)!.name);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  };
  return { host, box, click, button, choose };
}

describe('ReviewList', () => {
  it('remembers by default what the server offers, and what the owner ticks or unticks', async () => {
    const onCategorise = vi.fn();
    const { box, click, choose } = await show(<ReviewList busy={false} categories={categories} onCategorise={onCategorise}
      txns={[txn('Shop'), txn('Transfer', { remember: false })]} />);
    expect([box('Remember the category for Invented Shop').checked, box('Remember the category for Invented Transfer').checked]).toEqual([true, false]);
    await choose('Category for Invented Shop on 2031-03-02', 'food');
    await click(box('Remember the category for Invented Shop'));
    await choose('Category for Invented Shop on 2031-03-02', 'fun');
    await choose('Category for Invented Transfer on 2031-03-02', 'fun');
    expect(onCategorise.mock.calls).toEqual([['Shop', 'food', true], ['Shop', 'fun', false], ['Transfer', 'fun', false]]);
  });

  it('approves every guess shown at once, each with its own choice to remember', async () => {
    const onApprove = vi.fn();
    const { box, click, button } = await show(<ReviewList busy={false} categories={categories} onCategorise={() => {}} onApprove={onApprove}
      txns={[txn('A', { source: 'agent_guess', categoryId: 'food' }), txn('B', { source: 'agent_guess', categoryId: 'fun' }), txn('C')]} />);
    await click(box('Remember the category for Invented B'));
    await click(button('Approve all 2 guesses shown'));
    expect(onApprove).toHaveBeenCalledWith([{ id: 'A', categoryId: 'food', remember: true }, { id: 'B', categoryId: 'fun', remember: false }]);
  });
});

describe('ReconcileSection', () => {
  it('switches to every month, where no month is picked, and shows what an approval also did', async () => {
    const onAllMonths = vi.fn();
    const props = { month: '2031-03', data: { categories, review: [] }, busy: false, error: null, onMonth: () => {}, onAllMonths, onCategorise: () => {} };
    const { host, click } = await show(<ReconcileSection {...props} notice="Also categorised 2 other transactions by the same rule." />);
    expect(host.textContent).toContain('Also categorised 2');
    await click(host.querySelector<HTMLInputElement>('.bud-review-when input[type="checkbox"]')!);
    expect(onAllMonths).toHaveBeenCalledWith(true);
    await act(async () => { root!.render(<ReconcileSection {...props} allMonths />); });
    expect(host.querySelector('input[type="month"]')).toBeNull();
    expect(host.textContent).toContain('Nothing to categorise.');
  });
});

describe('Categorize tab', () => {
  const client = (over: Partial<CategorizeClient> = {}): CategorizeClient => ({
    loadReview: vi.fn(async (month: string, allMonths: boolean) => ({ state: 'ok' as const, data: { month, allMonths, categories, review: [txn('Shop', { source: 'agent_guess', categoryId: 'food' })] } })),
    approve: vi.fn(async () => ({ alsoChanged: 0, notRemembered: 0 })),
    suggest: vi.fn(async () => ({ asked: 3, suggested: 2, failed: false, remaining: 0 })), ...over,
  });

  it('shows every month unless a link named one', async () => {
    const all = client();
    await show(<Categorize search="" client={all} />);
    expect(all.loadReview).toHaveBeenLastCalledWith(expect.stringMatching(/^\d{4}-\d{2}$/), true);
    act(() => root!.unmount());
    const one = client();
    const { host } = await show(<Categorize search="?month=2031-03" client={one} />);
    expect(one.loadReview).toHaveBeenLastCalledWith('2031-03', false);
    expect(host.querySelector('input[type="month"]')).not.toBeNull();
  });

  it('asks the AI from its button, says what came back and reloads, marking guesses as the AI’s', async () => {
    const c = client();
    const { host, click, button } = await show(<Categorize search="" client={c} />);
    expect(host.textContent).toContain('AI suggestion');
    await click(button('Categorize with AI'));
    expect(c.suggest).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('The AI suggested 2 categories.');
    expect(c.loadReview).toHaveBeenCalledTimes(2);
    await click(button('Confirm guess'));
    expect(c.approve).toHaveBeenCalledWith([{ id: 'Shop', categoryId: 'food', remember: true }]);
  });

  it('says so when the AI could not be asked', async () => {
    const { host, click, button } = await show(<Categorize search="" client={client({ suggest: vi.fn(async () => ({ asked: 0, suggested: 0, failed: true, remaining: 5 })) })} />);
    await click(button('Categorize with AI'));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('could not make suggestions');
    expect(button('Categorize with AI').disabled).toBe(false);
  });

  it('words what a request did', () => {
    expect(suggestNotice({ asked: 2, suggested: 0, failed: false, remaining: 0 })).toBe('The AI was not sure about any of these.');
    expect(suggestNotice({ asked: 0, suggested: 0, failed: false, remaining: 0 })).toContain('nothing to ask');
    expect(suggestNotice({ asked: 9, suggested: 1, failed: true, remaining: 4 })).toContain('4 not yet looked at');
  });
});

describe('approvalNotice', () => {
  it('says only what happened beyond the click', () => {
    expect(approvalNotice({ alsoChanged: 0, notRemembered: 0 })).toBeNull();
    expect(approvalNotice({ alsoChanged: 1, notRemembered: 0 })).toBe('Also categorised 1 other transaction by the same rule.');
    expect(approvalNotice({ alsoChanged: 0, notRemembered: 2 })).toContain('2 could not be remembered');
  });
});

describe('RulesEditor', () => {
  const client = (over: Partial<RulesClient> = {}): RulesClient => ({
    loadRules: vi.fn(async () => ({ state: 'ok' as const, data: { yaml: 'rules: []\n' } })), saveRules: vi.fn(async () => ({ changed: 3 })), ...over,
  });
  const type = (box: HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

  it('shows the stored rules, saves an edit and says what it changed', async () => {
    const c = client();
    const { host, click, button } = await show(<RulesEditor client={c} />);
    const box = host.querySelector('textarea')!;
    expect(box.value).toBe('rules: []\n');
    expect(button('Save rules').disabled).toBe(true);
    await type(box, 'rules:\n');
    await click(button('Save rules'));
    expect(c.saveRules).toHaveBeenCalledWith('rules:\n');
    expect(host.textContent).toContain('Saved. 3 transactions re-categorised.');
    expect(button('Save rules').disabled).toBe(true);
  });

  it('keeps what was typed when the rules are refused, and can put the saved text back', async () => {
    const { host, click, button } = await show(<RulesEditor client={client({ saveRules: vi.fn(async () => { throw new Error('Rule 1: needs a "category" name'); }) })} />);
    await type(host.querySelector('textarea')!, 'rules:\n  - match: x\n');
    await click(button('Save rules'));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Rule 1: needs a "category" name');
    expect(host.querySelector('textarea')!.value).toContain('match: x');
    await click(button('Undo changes'));
    expect(host.querySelector('textarea')!.value).toBe('rules: []\n');
  });
});

describe('budget client, approvals', () => {
  it('asks for every month, approves several and saves rules', async () => {
    const seen: string[] = [];
    const c = createBudgetClient(async (path, init) => { seen.push(`${init?.method} ${path} ${String(init?.body ?? '')}`.trim()); return new Response(JSON.stringify({ categories: [], transactions: [], labels: [] })); });
    await c.loadReview('2031-03', true);
    expect(seen).toContain('GET /api/budget/transactions?needsReview=true&limit=500');
    seen.length = 0;
    await c.approve([{ id: 't', categoryId: 'food', remember: true }]);
    await c.saveRules('rules: []');
    expect(seen).toEqual([
      'POST /api/budget/transactions/approve {"items":[{"id":"t","categoryId":"food","remember":true}]}',
      'PUT /api/budget/rules {"yaml":"rules: []"}',
    ]);
  });
});
