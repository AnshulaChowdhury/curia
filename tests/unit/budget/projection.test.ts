import { describe, it, expect, vi } from 'vitest';
import { NetWorthProjector, project } from '../../../src/budget/projection.js';
import { netWorth, type BudgetAccount } from '../../../src/budget/accounts-store.js';
import { BudgetReader, projectionForAgent } from '../../../src/budget/budget-reader.js';
import type { BudgetPlan } from '../../../src/budget/budget-store.js';
import type { ProposedRow } from '../../../src/budget/proposal-store.js';

const account = (side: 'asset' | 'debt', balanceCents: number | null, currency = 'CAD') => ({ side, balanceCents, currency }) as BudgetAccount;
const worth = netWorth([account('asset', 1_000_000), account('debt', 400_000), account('asset', 5, 'USD')]);
const cat = (categoryId: string, kind: 'expense' | 'income' | 'savings', amounts: Array<number | null>) =>
  ({ categoryId, name: categoryId, kind, labelId: null, amounts: amounts.map(cents => ({ cents, own: false })) });
const plan: BudgetPlan = { months: ['2031-04', '2031-05'], categories: [cat('pay', 'income', [500_000, 500_000]), cat('rent', 'expense', [200_000, null]), cat('save', 'savings', [100_000, 100_000])] };
const row = (over: Partial<ProposedRow>): ProposedRow => ({ action: 'update', name: 'x', kind: 'expense', categoryId: null, amounts: [], ...over });

describe('project', () => {
  it('adds income and takes expenses from today\'s net worth, month on month; savings are kept', () => {
    const p = project(worth, plan);
    expect(p.today).toEqual({ netWorthCents: 600_000, assetsCents: 1_000_000, debtsCents: 400_000 });
    expect(p.leftOut).toBe(1);
    expect(p.months.map(m => [m.incomeCents, m.expenseCents, m.changeCents, m.netWorthCents])).toEqual([
      [500_000, 200_000, 300_000, 900_000], [500_000, 0, 800_000, 1_400_000],
    ]);
  });

  it('includes waiting changes: new, changed, retyped, archived and cleared', () => {
    const p = project(worth, plan, [
      row({ action: 'create', amounts: [{ month: '2031-04', cents: 50_000, was: null }, { month: '2031-09', cents: 1, was: null }] }),
      row({ categoryId: 'rent', amounts: [{ month: '2031-04', cents: 250_000, was: 200_000 }, { month: '2031-05', cents: null, was: null }] }),
      row({ categoryId: 'save', kind: 'expense' }),
      row({ action: 'archive', categoryId: 'pay', kind: 'income' }),
    ]);
    expect(p.months.map(m => [m.incomeCents, m.expenseCents])).toEqual([[0, 400_000], [0, 100_000]]);
  });

  it('gives no net worth without a balance to start from, and marks a month with nothing budgeted', () => {
    const p = project(netWorth([account('asset', null)]), { months: ['2031-04'], categories: [cat('a', 'expense', [null])] });
    expect(p.today).toBeNull();
    expect(p.months[0]).toMatchObject({ netWorthCents: null, changeCents: 0, empty: true });
    expect(project(netWorth([]), plan).today).toBeNull();
  });
});

describe('project, starting with this month', () => {
  const actuals = (done: Record<string, { inCents: number; outCents: number }> = {}) =>
    ({ month: '2031-04', categories: new Map(Object.entries(done)), transactions: 3, uncategorised: 1 });

  it('adds only what is still to come this month, and runs later months on from there', () => {
    const p = project(worth, plan, [], actuals({ pay: { inCents: 400_000, outCents: 0 }, rent: { inCents: 0, outCents: 50_000 }, save: { inCents: 0, outCents: 90_000 } }));
    expect(p.thisMonth).toEqual({ month: '2031-04', incomeCents: 100_000, expenseCents: 150_000, changeCents: -50_000, netWorthCents: 550_000, transactions: 3, uncategorised: 1 });
    expect(p.months.map(m => [m.month, m.changeCents, m.netWorthCents])).toEqual([['2031-05', 450_000, 1_050_000]]);
  });

  it('counts nothing more for a category past its budget', () => {
    const p = project(worth, plan, [], actuals({ pay: { inCents: 600_000, outCents: 0 }, rent: { inCents: 0, outCents: 250_000 } }));
    expect(p.thisMonth).toMatchObject({ incomeCents: 0, expenseCents: 0, netWorthCents: 600_000 });
  });

  it('counts waiting changes to this month against what has already happened', () => {
    const p = project(worth, plan, [
      row({ categoryId: 'rent', amounts: [{ month: '2031-04', cents: 300_000, was: 200_000 }] }),
      row({ action: 'create', amounts: [{ month: '2031-04', cents: 20_000, was: null }] }),
    ], actuals({ rent: { inCents: 0, outCents: 50_000 } }));
    expect(p.thisMonth).toMatchObject({ incomeCents: 500_000, expenseCents: 270_000, netWorthCents: 830_000 });
  });

  it('gives only the change without a balance, and no current month the plan does not cover', () => {
    expect(project(netWorth([]), plan, [], actuals()).thisMonth).toMatchObject({ netWorthCents: null, changeCents: 300_000 });
    const later = project(worth, plan, [], { ...actuals(), month: '2031-01' });
    expect(later.thisMonth).toBeUndefined();
    expect(later.months).toHaveLength(2);
  });
});

describe('NetWorthProjector', () => {
  const build = () => {
    const budget = {
      plan: vi.fn(async () => plan), planRange: vi.fn(async () => plan),
      monthActuals: vi.fn(async (month: string) => ({ month, categories: new Map(), transactions: 0, uncategorised: 0 })),
    };
    const projector = new NetWorthProjector(budget, { summary: async () => worth, withoutBalance: async () => 0 }, 'America/Toronto', () => new Date('2031-04-01T02:00:00Z'));
    return { budget, projector };
  };

  it('projects the budget as it stands from this month through a month, however far, and nothing for the past', async () => {
    const { budget, projector } = build(); // still March in Toronto
    expect((await projector.through('2035-06')).months).toHaveLength(2);
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2035-06');
    expect(budget.monthActuals).toHaveBeenLastCalledWith('2031-03');
    await projector.through('2031-03');
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2031-03');
    const past = await projector.through('2031-02');
    expect(past.months).toEqual([]);
    expect(past.thisMonth).toBeUndefined();
    expect(past.today).not.toBeNull();
    expect(budget.planRange).toHaveBeenCalledTimes(2);
  });

  it('narrows today to labelled accounts and months to labelled categories, counting what that leaves out', async () => {
    const mine = netWorth([
      { ...account('asset', 700), labelId: 'j' }, { ...account('debt', 200), labelId: 'j' }, { ...account('asset', 5000), labelId: 'm' }, { ...account('asset', 9), labelId: null },
    ]);
    const labelled: BudgetPlan = { months: ['2031-04'], categories: [
      { ...cat('pay', 'income', [1000]), labelId: 'j' }, { ...cat('rent', 'expense', [400]), labelId: 'j' }, { ...cat('other', 'expense', [50]), labelId: 'm' }, cat('none', 'expense', [7]),
    ] };
    const projector = new NetWorthProjector({ plan: async () => labelled, planRange: async () => labelled, monthActuals: async () => { throw new Error('not read for labels'); } },
      { summary: async () => mine, withoutBalance: async () => 3 }, 'America/Toronto', () => new Date('2031-03-15T12:00:00Z'));
    const p = await projector.currentForLabels(1, ['j']);
    expect(p.today).toMatchObject({ netWorthCents: 500, assetsCents: 700, debtsCents: 200 });
    expect(p.months.map(m => [m.incomeCents, m.expenseCents])).toEqual([[1000, 400]]);
    expect(p.leftOutByLabel).toEqual({ unlabelledAccounts: 1, unlabelledCategories: ['none'], labelledAccountsWithoutBalance: 3 });
    expect((await projector.currentForLabels(1, ['nobody'])).today).toBeNull();
  });

  it('runs from this month in the owner timezone to the last month proposed', async () => {
    const { budget, projector } = build();
    await projector.forRows([row({ amounts: [{ month: '2031-03', cents: 1, was: null }, { month: '2031-08', cents: 1, was: null }] })]);
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2031-08'); // still March in Toronto
    await projector.forRows([]);
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2031-09');
    await projector.forRows([row({ amounts: [{ month: '2040-01', cents: 1, was: null }] })]);
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2033-03');
    await projector.current(99);
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2033-03');
    await projector.current(2);
    expect(budget.planRange).toHaveBeenLastCalledWith('2031-03', '2031-05');
  });

  it('reaches the specialist in dollars, totals only, with its assumptions', async () => {
    const { projector } = build();
    const out = await new BudgetReader({} as never, projector).netWorth(2);
    expect(out).toMatchObject({ currency: 'CAD', today: { netWorth: 6000, assets: 10000, debts: 4000 }, accountsLeftOut: 1 });
    expect(out.months[0]).toEqual({ month: '2031-04', income: 5000, expenses: 2000, changeFromToday: 3000, netWorthAtMonthEnd: 9000 });
    expect(out.assumptions).toContain('No interest');
    expect(out.thisMonth).toBeUndefined(); // this plan starts after the current month
    const current = projectionForAgent(project(worth, plan, [], { month: '2031-04', categories: new Map([['pay', { inCents: 400_000, outCents: 0 }]]), transactions: 2, uncategorised: 1 }));
    expect(current.thisMonth).toEqual({ month: '2031-04', incomeStillExpected: 1000, spendingStillExpected: 2000, changeFromToday: -1000, netWorthAtMonthEnd: 5000, transactionsSoFar: 2, uncategorisedTransactions: 1 });
    expect(JSON.stringify(out)).not.toContain('institution');
  });
});
