// budget-reader.ts — what the budget specialist (agents/budget.yaml) may read, and nothing it may change.
//
// A read-only facade over BudgetStore. It has no method that sets a category, edits a budget, imports a file or touches the
// rules, so the specialist is read-only by design (ADR-062): the only way to add a write is to add a method here and change
// the ADR. Amounts leave here in dollars (a model cannot convert cents reliably); payee and description are bank text and
// are returned as data only.

import { BudgetError, type BudgetStore, type BudgetTransaction, type CategoryKind } from './budget-store.js';
import type { BudgetComment } from './comment-store.js';
import type { NetWorthProjector, Projection } from './projection.js';

type Store = Pick<BudgetStore, 'summary' | 'plan' | 'listTransactions' | 'totalTransactions' | 'listCategories'>;
/** The owner's labels, to turn the names asked for into ids. */
export type LabelList = () => Promise<Array<{ id: string; name: string }>>;
/** The comments on the month grid (ADR-078), for reading. */
export type CommentList = () => Promise<BudgetComment[]>;

/** What a label picks out: the account a transaction is on, or the category it is in. */
export type LabelBy = 'account' | 'category';
export interface LabelFilter { labels?: string[]; labelBy?: LabelBy }

interface Chosen { ids: string[]; names: string[] }

/**
 * The labels named, matched ignoring case. Anything else is refused with the names that exist: answering as if no label
 * had been asked for would give the whole budget as though it were one person's.
 */
async function chooseLabels(list: LabelList | undefined, asked: string[]): Promise<Chosen> {
  const all = list ? await list() : [];
  const known = all.length ? `The labels are: ${all.map(l => l.name).join(', ')}.` : 'The owner has made no labels yet.';
  if (asked.length === 0) throw new BudgetError(`Name at least one label, or leave labels out. ${known}`);
  const picked = asked.map(name => {
    const found = all.find(l => l.name.toLowerCase() === name.trim().toLowerCase());
    if (!found) throw new BudgetError(`There is no label called "${name.slice(0, 40)}". ${known}`, 'not_found');
    return found;
  });
  return { ids: [...new Set(picked.map(l => l.id))], names: [...new Set(picked.map(l => l.name))] };
}

const dollars = (cents: number): number => Math.round(cents) / 100;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Comments given with one reading of the plan, the newest ones. */
export const MAX_COMMENTS_READ = 150;

export interface BudgetSummaryForAgent {
  month: string;
  currency: 'CAD';
  categories: Array<{ name: string; archived?: true; budgeted: number | null; spent: number; remaining: number | null; state: 'no_budget' | 'under' | 'near' | 'over' }>;
  totals: { budgeted: number; spent: number; spentOnUncategorised: number };
  needsYou: { uncategorised: number; guesses: number; overBudget: number };
}

/** A month narrowed to the categories carrying some labels. */
export interface LabelledSummaryForAgent {
  month: string;
  currency: 'CAD';
  labelFilter: { labels: string[]; by: 'category' };
  categories: BudgetSummaryForAgent['categories'];
  totals: { budgeted: number; spent: number };
  overBudget: number;
  /** Not in the figures above. */
  leftOut: { unlabelledCategories: string[]; budgetedOnUnlabelled: number; spentOnUnlabelled: number; spentOnUncategorised: number };
}

export interface BudgetPlanForAgent {
  currency: 'CAD';
  months: string[];
  /** Every open category, with its budget in dollars for each month (null: none set). */
  categories: Array<{ name: string; type: CategoryKind; amounts: Record<string, number | null> }>;
  /** Given when labels were asked for. */
  labelFilter?: { labels: string[]; by: 'category' };
  leftOut?: { unlabelledCategories: string[] };
  /**
   * Comments on these categories and months. One with a category and no month is about the category; one with a month
   * and no category is about the month; one with both is about that amount.
   */
  comments?: Array<{ category?: string; month?: string; text: string; by: 'owner' | 'assistant' }>;
  /** Older comments not listed, so that a reply stays a readable size. */
  commentsLeftOut?: number;
}

export interface BudgetTransactionForAgent {
  /** The transaction's id, to name it in a proposed split. */
  id: string;
  date: string;
  account: string;
  payee: string;
  description: string;
  /** Negative = money out. */
  amount: number;
  category: string | null;
  categorisedBy: 'rule' | 'agent_guess' | 'you' | null;
  /** Given when the owner labelled it a transfer between their accounts. */
  transfer?: string;
  /** Given when the owner split it across categories (ADR-093): category is then null, and each part counts in its own. */
  split?: Array<{ category: string | null; amount: number; note?: string }>;
}

/** Net worth today for some account labels, and income less expenses for the same category labels. */
export interface LabelledNetWorthForAgent {
  currency: 'CAD';
  labelFilter: { labels: string[]; today: 'account'; months: 'category' };
  /** The labelled accounts' balances; null when none of them has a balance. */
  today: ProjectionForAgent['today'];
  accountsLeftOut: number;
  months: Array<{ month: string; income: number; expenses: number; incomeLessExpenses: number; nothingBudgeted?: true }>;
  leftOut: { unlabelledAccounts: number; unlabelledCategories: string[]; labelledAccountsWithoutBalance: number };
  assumptions: string;
}

export const LABELLED_ASSUMPTIONS =
  'Today counts only the accounts with these labels. Each month counts only the categories with these labels, from next month. Accounts and categories are labelled separately, so no projected net worth is given for a label.';

export interface TransactionsForAgent {
  transactions: BudgetTransactionForAgent[];
  /** Given when labels were asked for. The totals cover every match, not only those listed. */
  labelFilter?: { labels: string[]; by: LabelBy };
  totals?: { matching: number; moneyOut: number; moneyIn: number };
  leftOut?: { unlabelled: number };
}

export interface ProjectionForAgent {
  currency: 'CAD';
  /** From the account balances on the Overview; null when there are none. */
  today: { netWorth: number; assets: number; debts: number } | null;
  accountsLeftOut: number;
  /** What is left of the current month, which the later months run on from. */
  thisMonth?: {
    month: string; incomeStillExpected: number; spendingStillExpected: number; changeFromToday: number;
    netWorthAtMonthEnd: number | null; transactionsSoFar: number; uncategorisedTransactions: number;
  };
  months: Array<{ month: string; income: number; expenses: number; changeFromToday: number; netWorthAtMonthEnd: number | null; nothingBudgeted?: true }>;
  assumptions: string;
}

export const PROJECTION_ASSUMPTIONS =
  'Today\'s balances, plus this month\'s budgeted income not yet received and less its budgeted expenses not yet spent, then income minus expenses each month after. This month is only right when its transactions are imported and categorised: otherwise amounts can be counted twice. Savings and debt repayment are money kept. No interest, investment growth or change in property value.';

export function projectionForAgent(p: Projection): ProjectionForAgent {
  return {
    currency: 'CAD',
    today: p.today && { netWorth: dollars(p.today.netWorthCents), assets: dollars(p.today.assetsCents), debts: dollars(p.today.debtsCents) },
    accountsLeftOut: p.leftOut,
    ...(p.thisMonth ? { thisMonth: {
      month: p.thisMonth.month, incomeStillExpected: dollars(p.thisMonth.incomeCents), spendingStillExpected: dollars(p.thisMonth.expenseCents),
      changeFromToday: dollars(p.thisMonth.changeCents),
      netWorthAtMonthEnd: p.thisMonth.netWorthCents === null ? null : dollars(p.thisMonth.netWorthCents),
      transactionsSoFar: p.thisMonth.transactions, uncategorisedTransactions: p.thisMonth.uncategorised,
    } } : {}),
    months: p.months.map(m => ({
      month: m.month, income: dollars(m.incomeCents), expenses: dollars(m.expenseCents), changeFromToday: dollars(m.changeCents),
      netWorthAtMonthEnd: m.netWorthCents === null ? null : dollars(m.netWorthCents), ...(m.empty ? { nothingBudgeted: true as const } : {}),
    })),
    assumptions: PROJECTION_ASSUMPTIONS,
  };
}

export class BudgetReader {
  constructor(private readonly store: Store, private readonly projector?: Pick<NetWorthProjector, 'current' | 'currentForLabels'>,
    private readonly labelList?: LabelList, private readonly commentList?: CommentList) {}

  /** Net worth today and where the budget as it stands takes it. Totals only: no account is named. */
  netWorth(months?: number): Promise<ProjectionForAgent>;
  netWorth(months: number | undefined, labels: string[]): Promise<LabelledNetWorthForAgent>;
  async netWorth(months = 6, labels?: string[]): Promise<ProjectionForAgent | LabelledNetWorthForAgent> {
    if (!this.projector) throw new Error('Net worth is not available');
    if (!labels) return projectionForAgent(await this.projector.current(months));
    const chosen = await chooseLabels(this.labelList, labels);
    const p = await this.projector.currentForLabels(months, chosen.ids);
    const shaped = projectionForAgent(p);
    return {
      currency: 'CAD', labelFilter: { labels: chosen.names, today: 'account', months: 'category' },
      today: shaped.today, accountsLeftOut: p.leftOut,
      months: p.months.map(m => ({
        month: m.month, income: dollars(m.incomeCents), expenses: dollars(m.expenseCents), incomeLessExpenses: dollars(m.incomeCents - m.expenseCents),
        ...(m.empty ? { nothingBudgeted: true as const } : {}),
      })),
      leftOut: p.leftOutByLabel, assumptions: LABELLED_ASSUMPTIONS,
    };
  }

  summary(month: string): Promise<BudgetSummaryForAgent>;
  summary(month: string, labels: string[]): Promise<LabelledSummaryForAgent>;
  async summary(month: string, labels?: string[]): Promise<BudgetSummaryForAgent | LabelledSummaryForAgent> {
    if (!MONTH.test(month)) throw new Error('month must be YYYY-MM');
    const chosen = labels ? await chooseLabels(this.labelList, labels) : null;
    const s = await this.store.summary(month);
    const wanted = new Set(chosen?.ids);
    const listed = chosen ? s.categories.filter(c => c.labelId !== null && wanted.has(c.labelId)) : s.categories;
    const categories = listed.map(c => ({
      name: c.name,
      ...(c.archived ? { archived: true as const } : {}),
      budgeted: c.budgetedCents === null ? null : dollars(c.budgetedCents),
      spent: dollars(c.spentCents),
      remaining: c.remainingCents === null ? null : dollars(c.remainingCents),
      state: c.state,
    }));
    if (!chosen) {
      return {
        month: s.month, currency: 'CAD', categories,
        totals: { budgeted: dollars(s.totals.budgetedCents), spent: dollars(s.totals.spentCents), spentOnUncategorised: dollars(s.totals.uncategorisedSpentCents) },
        needsYou: s.needsYou,
      };
    }
    const sum = (rows: typeof s.categories, key: 'budgetedCents' | 'spentCents') => dollars(rows.reduce((n, c) => n + (c[key] ?? 0), 0));
    const unlabelled = s.categories.filter(c => c.labelId === null);
    return {
      month: s.month, currency: 'CAD', labelFilter: { labels: chosen.names, by: 'category' }, categories,
      totals: { budgeted: sum(listed, 'budgetedCents'), spent: sum(listed, 'spentCents') },
      overBudget: listed.filter(c => c.state === 'over' && !c.archived).length,
      leftOut: {
        unlabelledCategories: unlabelled.map(c => c.name), budgetedOnUnlabelled: sum(unlabelled, 'budgetedCents'),
        spentOnUnlabelled: sum(unlabelled, 'spentCents'), spentOnUncategorised: dollars(s.totals.uncategorisedSpentCents),
      },
    };
  }

  /** What is budgeted month by month, income and savings as well as spending. */
  async plan(from: string, months = 6, labels?: string[]): Promise<BudgetPlanForAgent> {
    if (!MONTH.test(from)) throw new Error('month must be YYYY-MM');
    const chosen = labels ? await chooseLabels(this.labelList, labels) : null;
    const p = await this.store.plan(from, Number.isFinite(months) ? Math.min(Math.max(1, Math.floor(months)), 24) : 6);
    const wanted = new Set(chosen?.ids);
    const listed = p.categories.filter(c => !chosen || (c.labelId !== null && wanted.has(c.labelId)));
    const ids = new Set(listed.map(c => c.categoryId));
    const comments = (this.commentList ? await this.commentList() : [])
      .filter(c => (c.categoryId === null || ids.has(c.categoryId)) && (c.month === null || p.months.includes(c.month)))
      .map(c => ({ ...(c.category === null ? {} : { category: c.category }), ...(c.month === null ? {} : { month: c.month }), text: c.text, by: c.author }));
    return {
      currency: 'CAD',
      months: p.months,
      ...(comments.length ? { comments: comments.slice(-MAX_COMMENTS_READ) } : {}),
      ...(comments.length > MAX_COMMENTS_READ ? { commentsLeftOut: comments.length - MAX_COMMENTS_READ } : {}),
      categories: listed.map(c => ({
        name: c.name,
        type: c.kind,
        amounts: Object.fromEntries(p.months.map((m, i) => { const cents = c.amounts[i]?.cents ?? null; return [m, cents === null ? null : dollars(cents)]; })),
      })),
      ...(chosen ? {
        labelFilter: { labels: chosen.names, by: 'category' as const },
        leftOut: { unlabelledCategories: p.categories.filter(c => c.labelId === null).map(c => c.name) },
      } : {}),
    };
  }

  /** Transactions the owner has not settled: uncategorised, or categorised only by a guess. */
  async needsReview(limit = 20, filter: LabelFilter = {}): Promise<TransactionsForAgent> {
    return this.shape({ needsReview: true, limit: this.clamp(limit, 20) }, filter);
  }

  async transactions(filter: { month: string; category?: string; limit?: number } & LabelFilter): Promise<TransactionsForAgent> {
    if (!MONTH.test(filter.month)) throw new Error('month must be YYYY-MM');
    let categoryId: string | undefined;
    if (filter.category) {
      const wanted = filter.category.trim().toLowerCase();
      // Open categories are listed first, so a reused name finds the open one.
      categoryId = (await this.store.listCategories({ includeArchived: true })).find(c => c.name.toLowerCase() === wanted)?.id;
      if (!categoryId) return { transactions: [] };
    }
    return this.shape({ month: filter.month, categoryId, limit: this.clamp(filter.limit, 25) }, filter);
  }

  private clamp(n: number | undefined, fallback: number): number {
    return Number.isFinite(n) ? Math.min(Math.max(1, Math.floor(n as number)), 50) : fallback;
  }

  private async shape(query: Parameters<Store['listTransactions']>[0] & object, filter: LabelFilter): Promise<TransactionsForAgent> {
    const by: LabelBy = filter.labelBy ?? 'account';
    const chosen = filter.labels ? await chooseLabels(this.labelList, filter.labels) : null;
    const narrowed = chosen ? { ...query, ...(by === 'account' ? { accountLabelIds: chosen.ids } : { categoryLabelIds: chosen.ids }) } : query;
    const [rows, categories, totals] = await Promise.all([
      this.store.listTransactions(narrowed), this.store.listCategories({ includeArchived: true }),
      chosen ? this.store.totalTransactions(narrowed, by) : null,
    ]);
    const names = new Map(categories.map(c => [c.id, c.archived ? `${c.name} (archived)` : c.name]));
    return {
      transactions: rows.map((t: BudgetTransaction) => ({
        id: t.id, date: t.date, account: t.account, payee: t.payee, description: t.description, amount: dollars(t.amountCents),
        category: t.categoryId ? (names.get(t.categoryId) ?? null) : null, categorisedBy: t.source,
        // Money moved between the owner's accounts: not spending or income.
        ...(t.transfer ? { transfer: `${t.amountCents < 0 ? 'to' : 'from'} ${t.transfer.account ?? 'outside these accounts'}` } : {}),
        ...(t.split ? { split: t.split.map(p => ({ category: names.get(p.categoryId) ?? null, amount: dollars(p.amountCents), ...(p.note ? { note: p.note } : {}) })) } : {}),
      })),
      ...(chosen && totals ? {
        labelFilter: { labels: chosen.names, by },
        totals: { matching: totals.count, moneyOut: dollars(totals.outCents), moneyIn: dollars(totals.inCents) },
        leftOut: { unlabelled: totals.unlabelled },
      } : {}),
    };
  }
}
