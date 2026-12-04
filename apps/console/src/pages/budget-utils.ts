// Pure logic for the personal budget pages. No React, no fetching.
import type { Projection } from './chat/proposal-client.js';
// Money is integer cents (CAD by default); negative = money out. Dates are YYYY-MM-DD.
// Bank text (payee, description) is untrusted: callers render it as text only.

// The shapes below mirror what the server returns (src/budget/budget-store.ts).
export type CategoryKind = 'expense' | 'income' | 'savings';
export const KIND_LABEL: Record<CategoryKind, string> = { income: 'Income', expense: 'Expenses', savings: 'Savings & debt paydown' };

export interface BudgetPlan {
  months: string[];
  categories: Array<{ categoryId: string; name: string; kind: CategoryKind; labelId?: string | null; amounts: Array<{ cents: number | null; own: boolean }> }>;
}

/** The whole budget as the Budgets page shows it, with net worth by month if it holds. */
export interface FullPlan extends BudgetPlan {
  truncated: boolean;
  projection: Projection | null;
}

/** The longest span the grid shows; the server holds to the same. */
export const MAX_GRID_MONTHS = 120;

export interface BudgetCategory {
  id: string;
  name: string;
  kind: CategoryKind;
  monthlyCents: number | null; // null = no budget set
  rollover: boolean;
  /** Archived: keeps its transactions, takes no new ones. */
  archived: boolean;
  transactionCount: number;
  labelId?: string | null;
}

/** A label the owner made, and how much carries it. */
export interface BudgetLabel { id: string; name: string; accounts: number; categories: number }

/** Where a comment on the month grid sits: a category (row heading), a month (column heading), or both (one amount). */
export interface CommentPlace { categoryId: string | null; month: string | null }
export const MAX_COMMENT_LENGTH = 500;
export interface BudgetComment extends CommentPlace { id: string; category: string | null; text: string; author: 'owner' | 'assistant'; createdAt: string }

/** One account for labelling: a hand-kept one has an `id`; bank and file-imported ones are known by `name`. */
export interface LabelledAccount { source: 'bank' | 'file' | 'manual'; id: string | null; name: string; labelId: string | null }

export interface BudgetTxn {
  id: string;
  account: string;
  date: string; // YYYY-MM-DD
  payee: string;
  description: string;
  amountCents: number; // negative = money out
  categoryId: string | null;
  source: 'rule' | 'agent_guess' | 'you' | null; // null = not categorised yet
  /** Whether to offer, by default, to remember the category chosen here for its merchant. */
  remember?: boolean;
  /** Set when labelled a transfer: the other account (null: outside these accounts) and the other side, where stored. */
  transfer?: { account: string | null; peerId: string | null } | null;
  /** Set when split across categories (categoryId is then null): the parts, which add up to the amount. */
  split?: SplitPart[] | null;
}

/** One category's part of a split transaction, of the transaction's sign. */
export interface SplitPart { categoryId: string; amountCents: number; note: string }

/** The most parts the server takes for one transaction. */
export const MAX_SPLIT_PARTS = 20;

/** A percentage as typed: up to two decimals, more than 0 and at most 100. In hundredths of a percent; null when not one. */
export function parsePercent(input: string): number | null {
  const s = input.trim().replace(/%$/, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole = '0', frac = ''] = s.split('.');
  const hundredths = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return hundredths > 0 && hundredths <= 10000 ? hundredths : null;
}

/**
 * Shares of a whole number of cents by percentages (in hundredths of a percent), which must add up to exactly 100%. Each
 * share is rounded to the cent and the last takes what rounding leaves, so the shares always add up to the total. Null
 * when the percentages do not add up to 100%.
 */
export function centsByPercent(totalCents: number, hundredths: number[]): number[] | null {
  if (hundredths.reduce((n, h) => n + h, 0) !== 10000) return null;
  const shares = hundredths.slice(0, -1).map(h => Math.round((totalCents * h) / 10000));
  return [...shares, totalCents - shares.reduce((n, c) => n + c, 0)];
}

/** A stored transaction that is, or could be, the other side of a transfer. */
export interface TransferSide { id: string; account: string; date: string; amountCents: number }
export interface TransferChoice { account: string | null; peerId: string | null }
/** A transaction that looks like a transfer, and where to. */
export interface TransferSuggestion { transactionId: string; account: string | null; peer: TransferSide | null }
/** An account, and the savings category it counts towards if any. */
export interface SavingsAccount { account: string; categoryId: string | null; insideOnly: boolean }
export interface SavingsProgress {
  month: string;
  categories: Array<{
    categoryId: string; name: string; accounts: string[]; plannedCents: number | null; savedCents: number;
    yearPlannedCents: number; yearSavedCents: number;
  }>;
}

/** One category the owner approves, and whether to make it a rule. */
export interface Approval { id: string; categoryId: string; remember: boolean }

/** What an approval did beyond the transactions clicked. */
export interface Approved { alsoChanged: number; notRemembered: number }

/** What a request for AI suggestions did. */
export interface Suggested { asked: number; suggested: number; failed: boolean; remaining: number }

export function suggestNotice({ asked, suggested, failed, remaining }: Suggested): string {
  const first = suggested > 0 ? `The AI suggested ${suggested} categor${suggested === 1 ? 'y' : 'ies'}. Approve or change them below.`
    : asked > 0 ? 'The AI was not sure about any of these.' : 'There was nothing to ask the AI about. It needs uncategorised transactions and at least one category.';
  return [first, failed ? 'It stopped part way; press again to continue.' : '', remaining > 0 ? `${remaining} not yet looked at; press again.` : ''].filter(Boolean).join(' ');
}

export function approvalNotice({ alsoChanged, notRemembered }: Approved): string | null {
  const parts = [
    alsoChanged > 0 ? `Also categorised ${alsoChanged} other transaction${alsoChanged === 1 ? '' : 's'} by the same rule${alsoChanged === 1 ? '' : 's'}.` : '',
    notRemembered > 0 ? `Saved, but ${notRemembered} could not be remembered as a rule. Check the Rules tab.` : '',
  ].filter(Boolean);
  return parts.join(' ') || null;
}

export type BudgetStatus = 'under' | 'near' | 'over';

export interface CategorySummary {
  categoryId: string;
  name: string;
  archived: boolean;
  budgetedCents: number | null;
  spentCents: number;
  remainingCents: number | null;
  state: 'no_budget' | BudgetStatus;
}

export interface BudgetSummary {
  month: string;
  categories: CategorySummary[];
  totals: { budgetedCents: number; spentCents: number; uncategorisedSpentCents: number };
  needsYou: { uncategorised: number; guesses: number; overBudget: number };
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonth(s: string): boolean {
  return MONTH_RE.test(s);
}

export function shiftMonth(month: string, delta: number): string {
  if (!isMonth(month)) throw new Error(`Invalid month: ${month}`);
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + delta;
  const year = y + Math.floor(m / 12);
  const mon = ((m % 12) + 12) % 12;
  return `${String(year).padStart(4, '0')}-${String(mon + 1).padStart(2, '0')}`;
}

export function formatMonth(month: string, locale?: string): string {
  if (!isMonth(month)) return month;
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1));
  return d.toLocaleDateString(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' });
}

/** "Nov 2026", for a column heading. */
export function formatMonthShort(month: string, locale?: string): string {
  if (!isMonth(month)) return month;
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1));
  return d.toLocaleDateString(locale, { year: 'numeric', month: 'short', timeZone: 'UTC' });
}

/**
 * A figure in a table whose caption names the currency: "6,000", with cents only when there are some. Always grouped
 * with commas, so that what a box shows can be read back by parseDollarsToCents.
 */
export function formatAmount(cents: number): string {
  const abs = Math.abs(Math.trunc(cents));
  const whole = Math.floor(abs / 100).toLocaleString('en-CA');
  const rest = abs % 100;
  return `${cents < 0 && abs > 0 ? '-' : ''}${whole}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}

/** Format integer cents as currency. Never uses floats for the arithmetic. */
export function formatCents(cents: number, currency = 'CAD', locale?: string): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const units = Math.floor(abs / 100);
  const rem = abs % 100;
  const nf = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });
  // Format whole units and cents separately from the integer to avoid float rounding surprises.
  const base = nf.format(units + rem / 100);
  return sign + base;
}

/** Parse a user-typed dollar amount ("12", "12.5", "1,200.00") to cents. Returns null when invalid. */
export function parseDollarsToCents(input: string): number | null {
  const s = input.trim().replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole = '0', frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

export function centsToDollarInput(cents: number): string {
  const abs = Math.abs(cents);
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** The month a date falls in, in the viewer's own time zone. */
export function currentMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export const STATUS_LABEL: Record<BudgetStatus, string> = {
  under: 'Under budget',
  near: 'Near limit',
  over: 'Over budget',
};

/** Bar fill percent, clamped for display. The real ratio stays available for text. */
export function barPercent(ratio: number): number {
  if (!Number.isFinite(ratio)) return 100;
  return Math.min(Math.max(Math.round(ratio * 100), 0), 100);
}

/** Summary for the morning-brief Money card (and, later, the phone app). Props in, nothing fetched. */
export interface MoneySummary {
  month: string;
  top: Array<{ id: string; name: string; spentCents: number; budgetCents: number; status: BudgetStatus }>;
  needsYouCount: number;
}

// ---- Money over time (dashboard) ----

export interface PeriodCompare { currentCents: number; previousCents: number | null }
export interface TrendMonth { month: string; outCents: number; inCents: number }
export interface BudgetTrend {
  asOf: string;
  firstDate: string | null;
  months: TrendMonth[];
  monthToDate: PeriodCompare;
  lastMonth: PeriodCompare;
  yearToDate: PeriodCompare;
}

/** A category's name as shown, marked when it is archived. */
export const displayName = (c: { name: string; archived: boolean }): string => (c.archived ? `${c.name} (archived)` : c.name);

/** Today in the viewer's own time zone, as YYYY-MM-DD. */
export function today(now = new Date()): string {
  return `${currentMonth(now)}-${String(now.getDate()).padStart(2, '0')}`;
}

// ---- Assets and debts (net worth) ----

export const ASSET_LABELS = { cash: 'Cash', investment: 'Investments', property: 'Property', vehicle: 'Vehicles', other_asset: 'Other assets' } as const;
export const DEBT_LABELS = { credit_card: 'Credit cards', line_of_credit: 'Lines of credit', mortgage: 'Mortgages', loan: 'Loans', other_debt: 'Other debts' } as const;
export type AccountType = keyof typeof ASSET_LABELS | keyof typeof DEBT_LABELS;

export interface BudgetAccount {
  id: string;
  source: 'bank' | 'manual';
  institution: string;
  name: string;
  mask: string | null;
  type: AccountType;
  side: 'asset' | 'debt';
  currency: string;
  balanceCents: number | null;
  asOf: string;
  labelId?: string | null;
}

export interface NetWorth {
  accounts: BudgetAccount[];
  totals: { assetsCents: number; debtsCents: number; netCents: number; savingsCents: number; leftOut: number };
}

export interface AccountGroup { type: AccountType; label: string; totalCents: number; accounts: BudgetAccount[] }

/** Whether a balance is part of the totals: the server adds up only Canadian-dollar rows that have one. */
export const counted = (a: BudgetAccount): boolean => a.balanceCents !== null && a.currency === 'CAD';

/** One side of the sheet, grouped by kind in a fixed order, largest balance first within a kind. */
export function groupAccounts(accounts: BudgetAccount[], side: 'asset' | 'debt'): AccountGroup[] {
  const labels: Record<string, string> = side === 'asset' ? ASSET_LABELS : DEBT_LABELS;
  return (Object.keys(labels) as AccountType[]).flatMap(type => {
    const rows = accounts.filter(a => a.side === side && a.type === type).sort((a, b) => (b.balanceCents ?? 0) - (a.balanceCents ?? 0));
    if (rows.length === 0) return [];
    return [{ type, label: labels[type]!, totalCents: rows.filter(counted).reduce((n, a) => n + a.balanceCents!, 0), accounts: rows }];
  });
}

// ---- Category validation (Budgets page) ----

export interface CategoryDraft { name: string; kind: CategoryKind; amount: string; rollover: boolean }

export interface DraftResult {
  ok: boolean;
  errors: { name?: string; amount?: string };
  /** `monthlyCents` is null when the amount was left blank: no usual amount, only what individual months are given. */
  value?: { name: string; kind: CategoryKind; monthlyCents: number | null; rollover: boolean };
}

export function validateDraft(draft: CategoryDraft, existing: BudgetCategory[], editingId: string | null): DraftResult {
  const errors: DraftResult['errors'] = {};
  const name = draft.name.trim();
  if (!name) errors.name = 'Enter a name.';
  else if (name.length > 60) errors.name = 'Keep the name under 60 characters.';
  else if (existing.some(c => c.id !== editingId && !c.archived && c.name.toLowerCase() === name.toLowerCase())) {
    errors.name = 'A category with this name already exists.';
  }
  const blank = draft.amount.trim() === '';
  const cents = blank ? null : parseDollarsToCents(draft.amount);
  if (!blank && cents === null) errors.amount = 'Enter an amount like 250 or 250.00, or leave it blank.';
  if (errors.name || errors.amount) return { ok: false, errors };
  return { ok: true, errors, value: { name, kind: draft.kind, monthlyCents: cents, rollover: draft.rollover } };
}
