// Data access for the budget pages: the owner-only /api/budget/* routes. Pages never fetch directly.
//
// The server computes the month's summary, so the console, the morning brief and the budget specialist show the same
// numbers; nothing here recalculates spending. A 401 or 403 means "locked": the pages never show partial data.
import { apiFetch } from '../api.js';
import type { SplitPart, AccountType, Approval, Approved, Suggested, BudgetCategory, BudgetComment, CommentPlace, BudgetLabel, BudgetSummary, LabelledAccount, FullPlan, CategoryKind, BudgetTrend, BudgetTxn, NetWorth, SavingsAccount, SavingsProgress, TransferChoice, TransferSide, TransferSuggestion } from './budget-utils.js';
import { currentMonth } from './budget-utils.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type BudgetLoad<T> =
  | { state: 'ok'; data: T }
  | { state: 'locked' }
  | { state: 'error'; message: string };

export interface ReviewData {
  month: string;
  /** True when `review` covers every month, not only `month`. */
  allMonths: boolean;
  categories: BudgetCategory[];
  /** Transactions with no category, or a guess the owner has not confirmed; all of the month's when `everything`. */
  review: BudgetTxn[];
  everything?: boolean;
  /** For labelling transfers: the accounts, and what looks like one. Absent when they could not be read. */
  transfers?: { accounts: string[]; suggestions: TransferSuggestion[] };
}

export interface CategoriesData {
  /** Archived ones too. */
  categories: BudgetCategory[];
  /** Empty when they could not be read, which costs only the picker. */
  labels: BudgetLabel[];
}

export interface BudgetsData {
  categories: BudgetCategory[];
  /** The owner's labels; empty when they could not be read, which costs only the pickers and the filter. */
  labels: BudgetLabel[];
  /** The whole budget, month by month. */
  plan: FullPlan;
  /** Comments on the grid; null when they could not be read, which costs only the comments. */
  comments: BudgetComment[] | null;
}

export interface DashboardData {
  summary: BudgetSummary;
  netWorth: NetWorth;
  trend: BudgetTrend;
  /** Connected banks that need the owner: a fresh login, or a sync that failed. */
  banksNeedingYou: Array<{ id: string; institution: string; status: 'needs_login' | 'error' }>;
  /** Planned against saved; absent when it could not be read, which costs only that panel. */
  savings?: SavingsProgress | null;
}

export interface AccountInput { id: string | null; name: string; type: AccountType; balanceCents: number }

export interface CategoryInput { id: string | null; name: string; kind: CategoryKind; monthlyCents: number | null; rollover: boolean }

/** Map an HTTP status to a load state. 401 and 403 are treated the same: locked. */
export function stateForStatus(status: number): 'ok' | 'locked' | 'error' {
  if (status === 401 || status === 403) return 'locked';
  return status >= 200 && status < 300 ? 'ok' : 'error';
}

class RequestFailed extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function createBudgetClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await f(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new RequestFailed(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.', res.status);
    }
    return (await res.json()) as T;
  }

  async function load<T>(read: () => Promise<T>): Promise<BudgetLoad<T>> {
    try {
      return { state: 'ok', data: await read() };
    } catch (e) {
      if (e instanceof RequestFailed && stateForStatus(e.status) === 'locked') return { state: 'locked' };
      console.error('budget load failed', e);
      return { state: 'error', message: 'Could not load the budget.' };
    }
  }

  // Archived ones too: the Categories page lists them, and the review list has to name one a transaction still points at.
  const categories = async () => (await call<{ categories: BudgetCategory[] }>('/api/budget/categories?archived=1')).categories;

  const labels = async () => (await call<{ labels?: BudgetLabel[] }>('/api/budget/labels')).labels ?? [];

  return {
    /** Every label, and every account that can carry one. */
    loadAccountLabels: () => load<{ labels: BudgetLabel[]; accounts: LabelledAccount[] }>(async () => {
      const [all, accounts] = await Promise.all([labels(), call<{ accounts: LabelledAccount[] }>('/api/budget/account-labels')]);
      return { labels: all, accounts: accounts.accounts };
    }),
    async createLabel(name: string): Promise<void> {
      await call('/api/budget/labels', 'POST', { name });
    },
    async renameLabel(id: string, name: string): Promise<void> {
      await call(`/api/budget/labels/${encodeURIComponent(id)}`, 'PATCH', { name });
    },
    async deleteLabel(id: string): Promise<void> {
      await call(`/api/budget/labels/${encodeURIComponent(id)}`, 'DELETE');
    },
    async setAccountLabel(account: LabelledAccount, labelId: string | null): Promise<void> {
      if (account.id) await call(`/api/budget/accounts/${encodeURIComponent(account.id)}/label`, 'PUT', { labelId });
      else await call('/api/budget/account-labels', 'PUT', { account: account.name, labelId });
    },
    async setCategoryLabel(id: string, labelId: string | null): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}/label`, 'PUT', { labelId });
    },
    loadCategories: () => load<CategoriesData>(async () => {
      const [cats, owned] = await Promise.all([
        categories(),
        labels().catch(err => { console.error('budget labels failed to load', err); return []; }),
      ]);
      return { categories: cats, labels: owned };
    }),
    /**
     * The whole budget for the Budgets tab. The grid always includes the `current` month and runs on to `through` when
     * later months have been asked for.
     */
    loadBudgets: (current = currentMonth(), through: string | null = null) => load<BudgetsData>(async () => {
      const [cats, plan, owned, comments] = await Promise.all([
        categories(),
        call<FullPlan>(`/api/budget/plan?all=1&from=${encodeURIComponent(current)}${through ? `&through=${encodeURIComponent(through)}` : ''}`),
        labels().catch(err => { console.error('budget labels failed to load', err); return []; }),
        call<{ comments?: BudgetComment[] }>('/api/budget/comments').then(r => r.comments ?? [])
          .catch(err => { console.error('budget comments failed to load', err); return null; }),
      ]);
      return { categories: cats, plan, labels: owned, comments };
    }),
    async addComment(place: CommentPlace, text: string): Promise<void> {
      await call('/api/budget/comments', 'POST', { ...place, text });
    },
    async deleteComment(id: string): Promise<void> {
      await call(`/api/budget/comments/${encodeURIComponent(id)}`, 'DELETE');
    },
    /** What still needs a category, in one month or in all of them. */
    loadReview: (month: string, allMonths: boolean, everything = false) => load<ReviewData>(async () => {
      const when = allMonths && !everything ? '' : `month=${encodeURIComponent(month)}`;
      const [cats, review, transfers] = await Promise.all([
        categories(),
        call<{ transactions: BudgetTxn[] }>(`/api/budget/transactions?${[when, everything ? '' : 'needsReview=true', 'limit=500'].filter(Boolean).join('&')}`),
        // Labelling transfers is an addition: without it, categorising still works.
        call<{ accounts: string[]; suggestions: TransferSuggestion[] }>(`/api/budget/transfers${when ? `?${when}` : ''}`)
          .catch(err => { console.error('budget transfers failed to load', err); return undefined; }),
      ]);
      return { month, allMonths, categories: cats, review: review.transactions, everything, transfers };
    }),
    transferMatches: async (id: string, account: string) =>
      (await call<{ matches: TransferSide[] }>(`/api/budget/transactions/${encodeURIComponent(id)}/transfer-matches?account=${encodeURIComponent(account)}`)).matches,
    async labelTransfer(id: string, choice: TransferChoice): Promise<void> {
      await call(`/api/budget/transactions/${encodeURIComponent(id)}/transfer`, 'PUT', choice);
    },
    async removeTransfer(id: string): Promise<void> {
      await call(`/api/budget/transactions/${encodeURIComponent(id)}/transfer`, 'DELETE');
    },
    confirmTransfers: (items: Array<{ id: string } & TransferChoice>) => call<{ labelled: number }>('/api/budget/transfers', 'POST', { items }),
    savingsAccounts: async () => (await call<{ accounts: SavingsAccount[] }>('/api/budget/savings-accounts')).accounts,
    async setSavingsAccount(account: string, categoryId: string | null, insideOnly: boolean): Promise<void> {
      await call('/api/budget/savings-accounts', 'PUT', { account, categoryId, insideOnly });
    },
    /** Asks the AI to suggest categories now. */
    suggest: () => call<Suggested>('/api/budget/transactions/suggest', 'POST'),
    /** Everything the dashboard shows: the chosen month, plus net worth, history and bank health as of today. */
    loadDashboard: (month: string, asOf: string) => load<DashboardData>(async () => {
      const [summary, netWorth, trend, banks, savings] = await Promise.all([
        call<BudgetSummary>(`/api/budget/summary?month=${encodeURIComponent(month)}`),
        call<NetWorth>('/api/budget/accounts'),
        call<BudgetTrend>(`/api/budget/trend?asOf=${encodeURIComponent(asOf)}`),
        // Bank connections are optional: without Plaid set up there are simply none to report.
        call<{ links: Array<{ id: string; institution: string; status: string }> }>('/api/budget/banks')
          .catch(err => { console.error('budget bank status failed', err); return { links: [] }; }),
        call<SavingsProgress>(`/api/budget/savings?month=${encodeURIComponent(month)}`)
          .catch(err => { console.error('budget savings failed to load', err); return null; }),
      ]);
      const banksNeedingYou = banks.links.flatMap(l => (l.status === 'needs_login' || l.status === 'error' ? [{ id: l.id, institution: l.institution, status: l.status as 'needs_login' | 'error' }] : []));
      return { summary, netWorth, trend, banksNeedingYou, savings };
    }),
    async saveAccount({ id, ...fields }: AccountInput): Promise<void> {
      if (id) await call(`/api/budget/accounts/${encodeURIComponent(id)}`, 'PUT', fields);
      else await call('/api/budget/accounts', 'POST', fields);
    },
    async deleteAccount(id: string): Promise<void> {
      await call(`/api/budget/accounts/${encodeURIComponent(id)}`, 'DELETE');
    },
    /** Syncs every connected bank, which also brings the latest balances. */
    async refreshBanks(): Promise<void> {
      await call('/api/budget/banks/sync', 'POST');
    },
    async saveCategory({ id, ...fields }: CategoryInput): Promise<void> {
      if (id) await call(`/api/budget/categories/${encodeURIComponent(id)}`, 'PATCH', fields);
      else await call('/api/budget/categories', 'POST', fields);
    },
    /** One month's own budget; null goes back to the usual amount. */
    async setMonthAmount(id: string, month: string, cents: number | null): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}/months/${encodeURIComponent(month)}`, 'PUT', { cents });
    },
    /** The same amount on several months at once. */
    async setMonthAmounts(id: string, months: string[], cents: number): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}/months`, 'PUT', { months, cents });
    },
    async renameCategory(id: string, name: string): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}`, 'PATCH', { name });
    },
    async setKind(id: string, kind: CategoryKind): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}`, 'PATCH', { kind });
    },
    async archiveCategory(id: string): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}/archive`, 'POST');
    },
    async deleteCategory(id: string): Promise<void> {
      await call(`/api/budget/categories/${encodeURIComponent(id)}`, 'DELETE');
    },
    approve: (items: Approval[]) => call<Approved>('/api/budget/transactions/approve', 'POST', { items }),
    loadRules: () => load<{ yaml: string }>(() => call<{ yaml: string }>('/api/budget/rules')),
    saveRules: (yaml: string) => call<{ changed: number }>('/api/budget/rules', 'PUT', { yaml }),
    async split(transactionId: string, parts: SplitPart[]): Promise<void> {
      await call(`/api/budget/transactions/${encodeURIComponent(transactionId)}/split`, 'PUT', { parts });
    },
    async unsplit(transactionId: string): Promise<void> {
      await call(`/api/budget/transactions/${encodeURIComponent(transactionId)}/split`, 'DELETE');
    },
    async categorise(transactionId: string, categoryId: string | null): Promise<void> {
      await call(`/api/budget/transactions/${encodeURIComponent(transactionId)}`, 'PATCH', { categoryId });
    },
  };
}

export const budgetClient = createBudgetClient();
