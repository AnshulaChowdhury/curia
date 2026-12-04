// budget-store.ts — personal budgeting: categories with monthly budgets, transactions, and the one summary every screen uses.
//
// Owner-only data. The console, the morning brief and the budget specialist all read the same `summary()`, so they can
// never disagree. Amounts are integer cents (negative = money out). Payee and description are untrusted bank text: they
// are stored and returned as plain strings and only ever rendered as text.

import { createHash } from 'node:crypto';
import type { DbPool } from '../db/connection.js';
import { MAX_RULES_BYTES, RulesError, directionOf, isGenericMerchant, matchRule, merchantKey, parseRules, ruleLabel, withPayeeRule } from './rules.js';
import { applyRules, loadRules, lockRules, openCategoryIds, readRulesText, renameCategoryInRules, writeRulesText, type Queryable } from './rule-store.js';
import { removeTransfers } from './transfer-store.js';
import { isUuid } from '../util/uuid.js';

export { MAX_RULES_BYTES } from './rules.js';

export type CategorisedBy = 'rule' | 'agent_guess' | 'you';

export const CATEGORY_KINDS = ['expense', 'income', 'savings'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

/** Budgets month by month: for each open category, what is budgeted in each of `months`. */
export interface BudgetPlan {
  months: string[];
  categories: Array<{
    categoryId: string;
    name: string;
    kind: CategoryKind;
    labelId: string | null;
    /** One per month, in order. `own` is true when the month has its own amount rather than the usual one. */
    amounts: Array<{ cents: number | null; own: boolean }>;
  }>;
}

export const MAX_PLAN_MONTHS = 24;
/** The longest span the Budgets page shows at once: ten years. */
export const MAX_GRID_MONTHS = 120;
/** Past months kept in sight when the whole budget is longer than the page can show. */
const GRID_MONTHS_BEHIND = 24;

export interface FullPlan extends BudgetPlan {
  /** True when some months with their own amounts fall outside the span returned. */
  truncated: boolean;
}

export interface BudgetCategory {
  id: string;
  name: string;
  kind: CategoryKind;
  monthlyCents: number | null;
  rollover: boolean;
  sortOrder: number;
  /** Archived: its transactions keep it, and nothing new can be put in it. */
  archived: boolean;
  transactionCount: number;
  /** The owner's label on it, if any. */
  labelId: string | null;
}

export interface BudgetTransaction {
  id: string;
  account: string;
  date: string;
  payee: string;
  description: string;
  amountCents: number;
  categoryId: string | null;
  source: CategorisedBy | null;
  ruleId: string | null;
  confidence: number | null;
  /** Whether approving a category here should, by default, make a rule for the merchant. */
  remember: boolean;
  /** Set when labelled a transfer: the other account (null: outside Curia) and the other side, where stored. */
  transfer: { account: string | null; peerId: string | null } | null;
  /** Set when the owner split it across categories (categoryId is then null): the parts, in order, adding up to it. */
  split: SplitPart[] | null;
}

/** One category's part of a split transaction. Same sign as the transaction, never zero. */
export interface SplitPart {
  categoryId: string;
  amountCents: number;
  note: string;
}

/** The most parts one transaction can be split into. */
export const MAX_SPLIT_PARTS = 20;

export interface NewTransaction {
  account: string;
  date: string;
  payee: string;
  description: string;
  amountCents: number;
  categoryId?: string | null;
  source?: CategorisedBy | null;
  ruleId?: string | null;
  confidence?: number | null;
  /** The bank's own id for the transaction (Plaid), so two identical purchases on one day stay two rows. */
  externalId?: string;
}

export interface CategorySummary {
  categoryId: string;
  name: string;
  /** Listed only in months where it has transactions. */
  archived: boolean;
  budgetedCents: number | null;
  spentCents: number;
  /** budgeted - spent; null when no budget is set. Negative when over. */
  remainingCents: number | null;
  state: 'no_budget' | 'under' | 'near' | 'over';
  /** The owner's label on the category, if any. */
  labelId: string | null;
}

export interface BudgetSummary {
  month: string;
  categories: CategorySummary[];
  totals: { budgetedCents: number; spentCents: number; uncategorisedSpentCents: number };
  needsYou: { uncategorised: number; guesses: number; overBudget: number };
}

/** What a month's counted transactions already add up to: the part of its budget the account balances reflect. */
export interface MonthActuals {
  month: string;
  /** Money in and out for each category that has any. */
  categories: Map<string, { inCents: number; outCents: number }>;
  /** How many transactions that is, with those that have no category, and how many of those there are. */
  transactions: number;
  uncategorised: number;
}

export interface PeriodCompare {
  /** Money out in the period, in cents. */
  currentCents: number;
  /** The same period one step earlier; null when the stored history does not reach back that far. */
  previousCents: number | null;
}

export interface BudgetTrend {
  asOf: string;
  /** The date of the oldest stored transaction, or null when there are none. */
  firstDate: string | null;
  /** Up to 24 months ending with asOf's month, starting no earlier than the first transaction. */
  months: Array<{ month: string; outCents: number; inCents: number }>;
  monthToDate: PeriodCompare;
  lastMonth: PeriodCompare;
  yearToDate: PeriodCompare;
}

const isoDay = (y: number, m0: number, d: number): string => new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
/** The same day of the month in another month, held to that month's last day (31 March -> 28 February). */
const clampedDay = (y: number, m0: number, d: number): string => isoDay(y, m0, Math.min(d, new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate()));

export interface TransactionFilter {
  month?: string;
  categoryId?: string;
  account?: string;
  needsReview?: boolean;
  limit?: number;
  /** Only transactions on accounts carrying one of these labels. */
  accountLabelIds?: string[];
  /** Only transactions in categories carrying one of these labels. */
  categoryLabelIds?: string[];
}

/** What every transaction a filter matches adds up to, however many are listed. */
export interface TransactionTotals { count: number; outCents: number; inCents: number }

/** True for a row that is spending or income: not a transfer, nor unsettled activity inside a savings-only account. */
const counted = (t: string): string => `NOT budget_set_aside(${t}.account, ${t}.source, ${t}.transfer)`;
const COUNTED = counted('budget_transactions');

/** Transactions that carry no label of one kind: their account has none, or their category (if any) has none. */
const UNLABELLED = {
  account: 'NOT EXISTS (SELECT 1 FROM budget_account_labels n WHERE n.account = budget_transactions.account)',
  // A split one is unlabelled while any of its parts is.
  category: `CASE WHEN budget_transactions.split THEN EXISTS (SELECT 1 FROM budget_transaction_splits s JOIN budget_categories c
      ON c.id = s.category_id WHERE s.transaction_id = budget_transactions.id AND c.label_id IS NULL)
    ELSE NOT EXISTS (SELECT 1 FROM budget_categories c WHERE c.id = budget_transactions.category_id AND c.label_id IS NOT NULL) END`,
} as const;

/**
 * The conditions a filter puts on budget_transactions, and the amount each matching row adds to a total: the whole
 * transaction, or for a split one filtered by category, only its parts in those categories.
 */
function transactionWhere(filter: TransactionFilter): { where: string[]; args: unknown[]; cents: string } {
  const where: string[] = [];
  const args: unknown[] = [];
  const inCategory = (cond: (col: string) => string): string =>
    `(${cond('budget_transactions.category_id')} OR (budget_transactions.split AND EXISTS (SELECT 1 FROM budget_transaction_splits s
       WHERE s.transaction_id = budget_transactions.id AND ${cond('s.category_id')})))`;
  if (filter.month) {
    const { start, end } = monthBounds(filter.month);
    args.push(start, end); where.push(`txn_date >= $${args.length - 1} AND txn_date < $${args.length}`);
  }
  // The parts of a split transaction a category filter matches: those conditions on s.category_id.
  const partConds: string[] = [];
  if (filter.categoryId) {
    args.push(filter.categoryId);
    const n = args.length;
    where.push(inCategory(col => `${col} = $${n}`));
    partConds.push(`s.category_id = $${n}`);
  }
  if (filter.account) { args.push(filter.account); where.push(`account = $${args.length}`); }
  if (filter.needsReview) where.push(`(source IS NULL OR source = 'agent_guess') AND ${COUNTED}`);
  if (filter.accountLabelIds) {
    args.push(filter.accountLabelIds);
    where.push(`account IN (SELECT n.account FROM budget_account_labels n WHERE n.label_id = ANY($${args.length}::uuid[]))`);
  }
  if (filter.categoryLabelIds) {
    args.push(filter.categoryLabelIds);
    const n = args.length;
    const labelled = (col: string): string => `${col} IN (SELECT c.id FROM budget_categories c WHERE c.label_id = ANY($${n}::uuid[]))`;
    where.push(inCategory(labelled));
    partConds.push(labelled('s.category_id'));
  }
  const cents = partConds.length === 0 ? 'amount_cents'
    : `CASE WHEN split THEN (SELECT COALESCE(sum(s.amount_cents), 0) FROM budget_transaction_splits s
         WHERE s.transaction_id = budget_transactions.id AND ${partConds.join(' AND ')}) ELSE amount_cents END`;
  return { where, args, cents };
}
const clause = (where: string[]): string => (where.length ? `WHERE ${where.join(' AND ')}` : '');

/** The caller did something not allowed: a bad value, a missing row, a name already in use. */
export class BudgetError extends Error {
  constructor(message: string, readonly kind: 'invalid' | 'not_found' | 'conflict' = 'invalid') {
    super(message);
  }
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NEAR_FRACTION = 0.85;
const MAX_CENTS = 2_000_000_000;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= MAX_CENTS;
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function fingerprint(t: Pick<NewTransaction, 'account' | 'date' | 'payee' | 'description' | 'amountCents' | 'externalId'>): string {
  const parts = [t.account, t.date, t.amountCents, t.payee, t.description];
  // Appended only when present, so every fingerprint already stored (file imports) stays the same.
  if (t.externalId) parts.push(t.externalId);
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

/** [first day, first day of the next month) for a YYYY-MM month. */
function monthBounds(month: string): { start: string; end: string } {
  if (!MONTH.test(month)) throw new BudgetError('month must be YYYY-MM');
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { start: `${month}-01`, end: `${next}-01` };
}

export function stateFor(budgeted: number | null, spent: number): CategorySummary['state'] {
  if (budgeted === null) return 'no_budget';
  if (spent > budgeted) return 'over';
  return budgeted > 0 && spent >= budgeted * NEAR_FRACTION ? 'near' : 'under';
}

interface CategoryRow { id: string; name: string; kind: CategoryKind; monthly_cents: number | null; rollover: boolean; sort_order: number; archived_at?: Date | null; transactions?: string; label_id?: string | null }
interface TxnRow {
  id: string; account: string; txn_date: string; payee: string; description: string; amount_cents: number;
  category_id: string | null; source: CategorisedBy | null; rule_id: string | null; confidence: string | null;
  transfer: boolean; transfer_account: string | null; transfer_peer_id: string | null; split: boolean;
}

const toCategory = (r: CategoryRow): BudgetCategory => ({
  id: r.id, name: r.name, kind: r.kind, monthlyCents: r.monthly_cents, rollover: r.rollover, sortOrder: r.sort_order,
  archived: r.archived_at != null, transactionCount: Number(r.transactions ?? 0), labelId: r.label_id ?? null,
});
/** Every column toCategory reads, for a RETURNING clause on budget_categories. */
const CATEGORY_COLUMNS = `id, name, kind, monthly_cents, rollover, sort_order, archived_at, label_id,
  (SELECT count(DISTINCT a.transaction_id) FROM budget_allocations a WHERE a.category_id = budget_categories.id)::text AS transactions`;

/** The database check that a split's parts add up, as the caller's error (another writer changed it meanwhile). */
export const splitConflict = (err: unknown): unknown =>
  (err as { constraint?: string }).constraint === 'budget_split_total' ? new BudgetError('The parts of the split no longer add up: reload and try again', 'conflict') : err;

/** The parts of a split as the caller gave them: 2 to MAX_SPLIT_PARTS, each a category, whole non-zero cents and a note. */
function splitParts(input: unknown): SplitPart[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > MAX_SPLIT_PARTS) {
    throw new BudgetError(`A split needs between 2 and ${MAX_SPLIT_PARTS} parts`);
  }
  return input.map((raw: unknown) => {
    const p = (raw ?? {}) as { categoryId?: unknown; amountCents?: unknown; note?: unknown };
    if (!isUuid(p.categoryId)) throw new BudgetError('Each part needs a category');
    if (!isInt(p.amountCents) || p.amountCents === 0) throw new BudgetError('Each part needs a whole number of cents, not zero');
    if (p.note !== undefined && typeof p.note !== 'string') throw new BudgetError('A note is text');
    return { categoryId: p.categoryId, amountCents: p.amountCents, note: text(p.note, 200) };
  });
}

/**
 * Splits one transaction into these parts, inside the caller's database transaction: the parts replace whatever category
 * or split it had, and a transfer stops being one. Refused unless every category is open and appears once, and the
 * parts are each of the transaction's sign and add up to it exactly. The database checks again at commit.
 */
export async function writeSplit(db: Queryable, id: string, parts: SplitPart[]): Promise<void> {
  const ids = [...new Set(parts.map(p => p.categoryId))];
  if (ids.length !== parts.length) throw new BudgetError('Each category can appear only once in a split');
  // Shared locks: none of them can be archived before this commits.
  const open = await db.query<{ id: string }>('SELECT id FROM budget_categories WHERE id = ANY($1::uuid[]) AND archived_at IS NULL FOR SHARE', [ids]);
  if (open.rowCount !== ids.length) throw new BudgetError('No such category', 'not_found');
  const found = await db.query<{ amount_cents: number }>('SELECT amount_cents FROM budget_transactions WHERE id = $1 FOR UPDATE', [id]);
  const amount = found.rows[0]?.amount_cents;
  if (amount === undefined) throw new BudgetError('No such transaction', 'not_found');
  if (amount === 0) throw new BudgetError('A transaction of zero cannot be split');
  if (parts.some(p => Math.sign(p.amountCents) !== Math.sign(amount))) {
    throw new BudgetError(amount < 0 ? 'Every part of money out is money out' : 'Every part of money in is money in');
  }
  const total = parts.reduce((n, p) => n + p.amountCents, 0);
  if (total !== amount) throw new BudgetError(`The parts add up to ${total} cents, not the transaction's ${amount}`);
  await removeTransfers(db, [id]);
  await db.query('DELETE FROM budget_transaction_splits WHERE transaction_id = $1', [id]);
  await db.query(`UPDATE budget_transactions SET split = true, category_id = NULL, source = 'you', rule_id = NULL, confidence = NULL WHERE id = $1`, [id]);
  await db.query(
    `INSERT INTO budget_transaction_splits (transaction_id, position, category_id, amount_cents, note)
     SELECT $1, p.position - 1, p.category_id, p.amount_cents, p.note
     FROM unnest($2::uuid[], $3::int[], $4::text[]) WITH ORDINALITY AS p (category_id, amount_cents, note, position)`,
    [id, parts.map(p => p.categoryId), parts.map(p => p.amountCents), parts.map(p => p.note)]);
}

/** The database trigger refusing a new assignment to an archived category, as the caller's error. */
export const archivedConflict = (err: unknown): unknown =>
  (err as { constraint?: string }).constraint === 'budget_category_archived' ? new BudgetError('That category is archived', 'conflict') : err;
/** `count` months starting at `from`. */
export function monthsFrom(from: string, count: number): string[] {
  if (!MONTH.test(from)) throw new BudgetError('month must be YYYY-MM');
  const [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => isoDay(y, m - 1 + i, 1).slice(0, 7));
}

/** The month `by` months after this one (negative: before). */
function shiftMonths(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return isoDay(y, m - 1 + by, 1).slice(0, 7);
}

/** How many months `from` through `to` covers; zero or less when `to` is earlier. */
function monthSpan(from: string, to: string): number {
  if (!MONTH.test(from) || !MONTH.test(to)) throw new BudgetError('month must be YYYY-MM');
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm) + 1;
}

function kindOf(v: unknown): CategoryKind {
  if (!CATEGORY_KINDS.includes(v as CategoryKind)) throw new BudgetError('The type must be expense, income or savings');
  return v as CategoryKind;
}

const toTxn = (r: TxnRow): BudgetTransaction => ({
  id: r.id, account: r.account, date: r.txn_date, payee: r.payee, description: r.description, amountCents: r.amount_cents,
  categoryId: r.category_id, source: r.source, ruleId: r.rule_id, confidence: r.confidence === null ? null : Number(r.confidence),
  remember: !isGenericMerchant(merchantKey(r.payee || r.description)),
  transfer: r.transfer ? { account: r.transfer_account, peerId: r.transfer_peer_id } : null,
  // Filled in by withParts.
  split: r.split ? [] : null,
});
const TXN_COLUMNS = `id, account, to_char(txn_date, 'YYYY-MM-DD') AS txn_date, payee, description, amount_cents, category_id, source, rule_id, confidence,
  transfer, transfer_account, transfer_peer_id, split`;

export class BudgetStore {
  constructor(private readonly pool: DbPool) {}

  // -- categories ------------------------------------------------------------------------------------------------

  /** The open categories; with `includeArchived`, the archived ones too, after them. */
  async listCategories(options: { includeArchived?: boolean } = {}): Promise<BudgetCategory[]> {
    const { rows } = await this.pool.query<CategoryRow>(
      `SELECT ${CATEGORY_COLUMNS} FROM budget_categories ${options.includeArchived ? '' : 'WHERE archived_at IS NULL'}
       ORDER BY (archived_at IS NOT NULL), sort_order, lower(name)`,
    );
    return rows.map(toCategory);
  }

  async createCategory(input: { name?: unknown; kind?: unknown; monthlyCents?: unknown; rollover?: unknown }): Promise<BudgetCategory> {
    const name = text(input.name, 60);
    if (!name) throw new BudgetError('A category needs a name');
    const monthlyCents = this.cents(input.monthlyCents);
    const kind = input.kind === undefined ? 'expense' : kindOf(input.kind);
    try {
      const { rows } = await this.pool.query<CategoryRow>(
        `INSERT INTO budget_categories (name, monthly_cents, rollover, kind, sort_order)
         VALUES ($1, $2, $3, $4, COALESCE((SELECT max(sort_order) + 1 FROM budget_categories), 0))
         RETURNING ${CATEGORY_COLUMNS}`,
        [name, monthlyCents, input.rollover === true, kind],
      );
      return toCategory(rows[0]!);
    } catch (err) {
      throw this.nameConflict(err);
    }
  }

  async updateCategory(id: string, input: { name?: unknown; kind?: unknown; monthlyCents?: unknown; rollover?: unknown }): Promise<BudgetCategory> {
    const sets: string[] = [];
    const args: unknown[] = [id];
    if (input.name !== undefined) {
      const name = text(input.name, 60);
      if (!name) throw new BudgetError('A category needs a name');
      args.push(name); sets.push(`name = $${args.length}`);
    }
    if (input.monthlyCents !== undefined) { args.push(this.cents(input.monthlyCents)); sets.push(`monthly_cents = $${args.length}`); }
    if (input.rollover !== undefined) { args.push(input.rollover === true); sets.push(`rollover = $${args.length}`); }
    if (input.kind !== undefined) { args.push(kindOf(input.kind)); sets.push(`kind = $${args.length}`); }
    if (sets.length === 0) throw new BudgetError('Nothing to change');
    // The name before a rename, so its rules can follow.
    const before = input.name === undefined ? undefined
      : (await this.pool.query<{ name: string }>('SELECT name FROM budget_categories WHERE id = $1 AND archived_at IS NULL', [id])).rows[0]?.name;
    try {
      const { rows } = await this.pool.query<CategoryRow>(
        `UPDATE budget_categories SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND archived_at IS NULL
         RETURNING ${CATEGORY_COLUMNS}`,
        args,
      );
      if (!rows[0]) throw new BudgetError('No such category', 'not_found');
      const category = toCategory(rows[0]);
      if (before !== undefined && before !== category.name) await renameCategoryInRules(this.pool, before, category.name);
      return category;
    } catch (err) {
      throw this.nameConflict(err);
    }
  }

  /** Closes a category to new transactions. The ones it has stay, so past months still add up. */
  async archiveCategory(id: string): Promise<BudgetCategory> {
    const { rows } = await this.pool.query<CategoryRow>(
      `UPDATE budget_categories SET archived_at = now(), updated_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING ${CATEGORY_COLUMNS}`,
      [id],
    );
    if (!rows[0]) throw new BudgetError('No such category', 'not_found');
    return toCategory(rows[0]);
  }

  /** Removes a category that has no transactions. One that has any can only be archived. */
  async deleteCategory(id: string): Promise<void> {
    const used = new BudgetError('This category has transactions. Archive it instead.', 'conflict');
    try {
      const done = await this.pool.query(
        `DELETE FROM budget_categories c WHERE c.id = $1 AND NOT EXISTS (SELECT 1 FROM budget_transactions t WHERE t.category_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM budget_transaction_splits s WHERE s.category_id = c.id)`,
        [id],
      );
      if (done.rowCount) return;
    } catch (err) {
      // A transaction landed in it between the check and the delete: the foreign key refuses.
      if ((err as { code?: string }).code === '23503') throw used;
      throw err;
    }
    const there = await this.pool.query('SELECT 1 FROM budget_categories WHERE id = $1', [id]);
    throw there.rowCount ? used : new BudgetError('No such category', 'not_found');
  }

  // -- budgets by month -----------------------------------------------------------------------------------------

  /** Sets one month's budget for an open category; null goes back to the usual monthly amount. */
  async setMonthAmount(id: string, month: string, cents: unknown): Promise<void> {
    if (!MONTH.test(month)) throw new BudgetError('month must be YYYY-MM');
    const value = this.cents(cents);
    const open = await this.pool.query('SELECT 1 FROM budget_categories WHERE id = $1 AND archived_at IS NULL', [id]);
    if (!open.rowCount) throw new BudgetError('No such category', 'not_found');
    if (value === null) await this.pool.query('DELETE FROM budget_month_amounts WHERE category_id = $1 AND month = $2', [id, month]);
    else {
      await this.pool.query(
        `INSERT INTO budget_month_amounts (category_id, month, cents) VALUES ($1, $2, $3)
         ON CONFLICT (category_id, month) DO UPDATE SET cents = EXCLUDED.cents`,
        [id, month, value],
      );
    }
  }

  /** Sets the same amount on several months of an open category at once: all of them, or none. null clears them. */
  async setMonthAmounts(id: string, months: unknown, cents: unknown): Promise<void> {
    if (!Array.isArray(months) || months.length === 0 || months.length > MAX_GRID_MONTHS
      || !months.every((m): m is string => typeof m === 'string' && MONTH.test(m))) {
      throw new BudgetError(`months must be 1 to ${MAX_GRID_MONTHS} months, each YYYY-MM`);
    }
    const value = this.cents(cents);
    const open = await this.pool.query('SELECT 1 FROM budget_categories WHERE id = $1 AND archived_at IS NULL', [id]);
    if (!open.rowCount) throw new BudgetError('No such category', 'not_found');
    if (value === null) await this.pool.query('DELETE FROM budget_month_amounts WHERE category_id = $1 AND month = ANY($2::text[])', [id, months]);
    else {
      await this.pool.query(
        `INSERT INTO budget_month_amounts (category_id, month, cents) SELECT $1, m, $3 FROM unnest($2::text[]) AS m
         ON CONFLICT (category_id, month) DO UPDATE SET cents = EXCLUDED.cents`,
        [id, [...new Set(months)], value],
      );
    }
  }

  async plan(from: string, count = 6): Promise<BudgetPlan> {
    if (!Number.isInteger(count) || count < 1 || count > MAX_PLAN_MONTHS) throw new BudgetError(`Choose between 1 and ${MAX_PLAN_MONTHS} months`);
    return this.planFor(monthsFrom(from, count));
  }

  /** The plan from one month through another, inclusive. */
  async planRange(from: string, to: string): Promise<BudgetPlan> {
    const count = monthSpan(from, to);
    if (count < 1 || count > MAX_GRID_MONTHS) throw new BudgetError(`Choose between 1 and ${MAX_GRID_MONTHS} months`);
    return this.planFor(monthsFrom(from, count));
  }

  /**
   * The whole budget: from the first month any open category has its own amount, or any month has a comment (or
   * `current`, if earlier) through the last (or `current` or `through`, if later). Longer than the page can show, it
   * starts two years back.
   */
  async planAll(current: string, through?: string): Promise<FullPlan> {
    for (const m of [current, through ?? current]) if (!MONTH.test(m)) throw new BudgetError('month must be YYYY-MM');
    const { rows } = await this.pool.query<{ first: string | null; last: string | null }>(
      `SELECT min(month) AS first, max(month) AS last FROM (
         SELECT m.month FROM budget_month_amounts m
         JOIN budget_categories c ON c.id = m.category_id AND c.archived_at IS NULL
         UNION ALL
         SELECT n.month FROM budget_comments n
         LEFT JOIN budget_categories c ON c.id = n.category_id WHERE c.archived_at IS NULL
       ) shown`);
    const earliest = [current, rows[0]?.first ?? current].sort()[0]!;
    const latest = [current, rows[0]?.last ?? current, through ?? current].sort()[2]!;
    let from = earliest;
    let to = latest;
    if (monthSpan(from, to) > MAX_GRID_MONTHS) {
      from = [earliest, shiftMonths(current, -GRID_MONTHS_BEHIND)].sort()[1]!;
      to = [latest, shiftMonths(from, MAX_GRID_MONTHS - 1)].sort()[0]!;
    }
    return { ...(await this.planRange(from, to)), truncated: from !== earliest || to !== latest };
  }

  private async planFor(months: string[]): Promise<BudgetPlan> {
    const [categories, own] = await Promise.all([
      this.listCategories(),
      this.pool.query<{ category_id: string; month: string; cents: number }>(
        'SELECT category_id, month, cents FROM budget_month_amounts WHERE month >= $1 AND month <= $2', [months[0], months[months.length - 1]]),
    ]);
    const set = new Map(own.rows.map(r => [`${r.category_id} ${r.month}`, r.cents]));
    return {
      months,
      categories: categories.map(c => ({
        categoryId: c.id, name: c.name, kind: c.kind, labelId: c.labelId,
        amounts: months.map(month => {
          const cents = set.get(`${c.id} ${month}`);
          return cents === undefined ? { cents: c.monthlyCents, own: false } : { cents, own: true };
        }),
      })),
    };
  }

  private cents(v: unknown): number | null {
    if (v === undefined || v === null) return null;
    if (!isInt(v) || v < 0) throw new BudgetError('monthlyCents must be a whole number of cents, zero or more');
    return v;
  }

  private nameConflict(err: unknown): unknown {
    return (err as { code?: string }).code === '23505' ? new BudgetError('A category with that name already exists', 'conflict') : err;
  }

  // -- transactions ----------------------------------------------------------------------------------------------

  /**
   * Adds transactions, skipping any already stored; one without a category takes its rule's, if a rule matches.
   * Returns how many were added and how many were duplicates.
   */
  async addTransactions(items: NewTransaction[]): Promise<{ added: number; duplicates: number }> {
    let added = 0;
    const [rules, open] = items.length ? await Promise.all([loadRules(this.pool), openCategoryIds(this.pool)]) : [[], new Map<string, string>()];
    for (let t of items) {
      if (!DAY.test(t.date) || !isInt(t.amountCents) || !text(t.account, 60)) throw new BudgetError('A transaction needs an account, a YYYY-MM-DD date and whole cents');
      const rule = t.categoryId ? undefined : matchRule(rules, merchantKey(text(t.payee, 200) || text(t.description, 500)), t.amountCents);
      const ruled = rule && open.get(rule.category.toLowerCase());
      if (rule && ruled) t = { ...t, categoryId: ruled, source: 'rule', ruleId: ruleLabel(rule) };
      const res = await this.pool.query(
        `INSERT INTO budget_transactions (account, txn_date, payee, description, amount_cents, category_id, source, rule_id, confidence, fingerprint)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (fingerprint) DO NOTHING`,
        [text(t.account, 60), t.date, text(t.payee, 200), text(t.description, 500), t.amountCents,
          t.categoryId ?? null, t.categoryId ? (t.source ?? 'you') : null, t.categoryId ? (t.ruleId ?? null) : null, t.categoryId ? (t.confidence ?? null) : null,
          fingerprint({ account: text(t.account, 60), date: t.date, payee: text(t.payee, 200), description: text(t.description, 500), amountCents: t.amountCents, externalId: t.externalId })],
      ).catch((err: unknown) => { throw archivedConflict(err); });
      added += res.rowCount ?? 0;
    }
    return { added, duplicates: items.length - added };
  }

  async listTransactions(filter: TransactionFilter = {}): Promise<BudgetTransaction[]> {
    const { where, args } = transactionWhere(filter);
    args.push(Math.min(Math.max(filter.limit ?? 200, 1), 500));
    const { rows } = await this.pool.query<TxnRow>(
      `SELECT ${TXN_COLUMNS} FROM budget_transactions ${clause(where)}
       ORDER BY txn_date DESC, created_at DESC LIMIT $${args.length}`,
      args,
    );
    return this.withParts(this.pool, rows.map(toTxn));
  }

  /** Fills in the parts of the split ones among these transactions. */
  private async withParts(db: Queryable, txns: BudgetTransaction[]): Promise<BudgetTransaction[]> {
    const ids = txns.filter(t => t.split).map(t => t.id);
    if (ids.length === 0) return txns;
    const { rows } = await db.query<{ transaction_id: string; category_id: string; amount_cents: number; note: string }>(
      `SELECT transaction_id, category_id, amount_cents, note FROM budget_transaction_splits
       WHERE transaction_id = ANY($1::uuid[]) ORDER BY transaction_id, position`, [ids]);
    const parts = new Map<string, SplitPart[]>();
    for (const r of rows) {
      const list = parts.get(r.transaction_id) ?? [];
      list.push({ categoryId: r.category_id, amountCents: r.amount_cents, note: r.note });
      parts.set(r.transaction_id, list);
    }
    return txns.map(t => (t.split ? { ...t, split: parts.get(t.id) ?? [] } : t));
  }

  /**
   * The totals of everything the filter matches that is spending or income, and how many it would also have matched but
   * for a missing label. Transfers are listed but not added up.
   */
  async totalTransactions(filter: TransactionFilter, labelBy: 'account' | 'category'): Promise<TransactionTotals & { unlabelled: number }> {
    const { where, args, cents } = transactionWhere(filter);
    const other = transactionWhere({ ...filter, accountLabelIds: undefined, categoryLabelIds: undefined });
    // A split part has its transaction's sign, so the direction is the transaction's.
    const [matched, unlabelled] = await Promise.all([
      this.pool.query<{ n: string; out: string; in: string }>(
        `SELECT count(*)::text AS n, COALESCE(-SUM(${cents}) FILTER (WHERE amount_cents < 0), 0)::text AS out,
                COALESCE(SUM(${cents}) FILTER (WHERE amount_cents > 0), 0)::text AS in
         FROM budget_transactions ${clause([...where, COUNTED])}`, args),
      this.pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM budget_transactions ${clause([...other.where, UNLABELLED[labelBy], COUNTED])}`, other.args),
    ]);
    const r = matched.rows[0]!;
    return { count: Number(r.n), outCents: Number(r.out), inCents: Number(r.in), unlabelled: Number(unlabelled.rows[0]!.n) };
  }

  /** The owner sets (or clears, with null) the category: that is always source "you". A transfer stops being one. */
  async categorise(ids: string[], categoryId: string | null): Promise<number> {
    if (ids.length === 0 || ids.length > 500) throw new BudgetError('Choose between 1 and 500 transactions');
    if (categoryId !== null) {
      const ok = await this.pool.query(`SELECT 1 FROM budget_categories WHERE id = $1 AND archived_at IS NULL`, [categoryId]);
      if (ok.rowCount === 0) throw new BudgetError('No such category', 'not_found');
    }
    return this.inTransaction(async db => {
      await removeTransfers(db, ids);
      // One category for the whole transaction ends a split.
      await db.query('DELETE FROM budget_transaction_splits WHERE transaction_id = ANY($1::uuid[])', [ids]);
      const res = await db.query(
        `UPDATE budget_transactions SET category_id = $2::uuid, source = CASE WHEN $2::uuid IS NULL THEN NULL ELSE 'you' END,
           rule_id = NULL, confidence = NULL, split = false WHERE id = ANY($1::uuid[])`,
        [ids, categoryId],
      );
      if (res.rowCount === 0) throw new BudgetError('No such transaction', 'not_found');
      return res.rowCount ?? 0;
    });
  }

  /**
   * The owner splits a transaction across categories: the parts replace whatever category or split it had, and a
   * transfer stops being one. The parts must add up to the transaction exactly, each of its sign.
   */
  async split(id: string, input: unknown): Promise<BudgetTransaction> {
    const parts = splitParts(input);
    try {
      return await this.inTransaction(async db => {
        await writeSplit(db, id, parts);
        return this.oneTransaction(db, id);
      });
    } catch (err) {
      throw splitConflict(archivedConflict(err));
    }
  }

  /** Ends a split: the transaction goes back to waiting for a category. */
  async unsplit(id: string): Promise<BudgetTransaction> {
    return this.inTransaction(async db => {
      const done = await db.query(
        `UPDATE budget_transactions SET split = false, source = NULL WHERE id = $1 AND split`, [id]);
      if (done.rowCount === 0) {
        const there = await db.query('SELECT 1 FROM budget_transactions WHERE id = $1', [id]);
        throw there.rowCount ? new BudgetError('That transaction is not split', 'conflict') : new BudgetError('No such transaction', 'not_found');
      }
      await db.query('DELETE FROM budget_transaction_splits WHERE transaction_id = $1', [id]);
      return this.oneTransaction(db, id);
    });
  }

  private async oneTransaction(db: Queryable, id: string): Promise<BudgetTransaction> {
    const { rows } = await db.query<TxnRow>(`SELECT ${TXN_COLUMNS} FROM budget_transactions WHERE id = $1`, [id]);
    if (!rows[0]) throw new BudgetError('No such transaction', 'not_found');
    return (await this.withParts(db, [toTxn(rows[0])]))[0]!;
  }

  // -- the summary every screen reads ----------------------------------------------------------------------------

  async summary(month: string): Promise<BudgetSummary> {
    const { start, end } = monthBounds(month);
    // Spending only: income and savings categories are planned by month but are not budgets that can be overspent.
    // An archived category appears only in months where it has transactions, and keeps its budget only for months that
    // were over before it was archived.
    const { rows } = await this.pool.query<{ id: string; name: string; archived: boolean; label_id: string | null; monthly_cents: number | null; spent: string }>(
      `SELECT c.id, c.name, c.label_id, c.archived_at IS NOT NULL AS archived,
              CASE WHEN c.archived_at IS NULL OR c.archived_at >= $2::date THEN COALESCE(m.cents, c.monthly_cents) END AS monthly_cents,
              COALESCE(-SUM(t.amount_cents) FILTER (WHERE t.amount_cents < 0), 0)::text AS spent
       FROM budget_categories c
       LEFT JOIN budget_month_amounts m ON m.category_id = c.id AND m.month = $3
       LEFT JOIN budget_allocations t ON t.category_id = c.id AND t.txn_date >= $1 AND t.txn_date < $2 AND ${counted('t')}
       WHERE c.kind = 'expense'
       GROUP BY c.id, m.cents HAVING c.archived_at IS NULL OR count(t.transaction_id) > 0
       ORDER BY (c.archived_at IS NOT NULL), c.sort_order, lower(c.name)`,
      [start, end, month],
    );
    const loose = await this.pool.query<{ uncategorised: string; spent: string; guesses: string }>(
      `SELECT count(*) FILTER (WHERE source IS NULL)::text AS uncategorised,
              COALESCE(-SUM(amount_cents) FILTER (WHERE source IS NULL AND amount_cents < 0), 0)::text AS spent,
              count(*) FILTER (WHERE source = 'agent_guess')::text AS guesses
       FROM budget_transactions WHERE txn_date >= $1 AND txn_date < $2 AND ${COUNTED}`,
      [start, end],
    );
    const categories: CategorySummary[] = rows.map(r => {
      const spentCents = Number(r.spent);
      return {
        categoryId: r.id, name: r.name, archived: r.archived, labelId: r.label_id, budgetedCents: r.monthly_cents, spentCents,
        remainingCents: r.monthly_cents === null ? null : r.monthly_cents - spentCents,
        state: stateFor(r.monthly_cents, spentCents),
      };
    });
    const l = loose.rows[0]!;
    return {
      month,
      categories,
      totals: {
        budgetedCents: categories.reduce((n, c) => n + (c.budgetedCents ?? 0), 0),
        spentCents: categories.reduce((n, c) => n + c.spentCents, 0) + Number(l.spent),
        uncategorisedSpentCents: Number(l.spent),
      },
      needsYou: { uncategorised: Number(l.uncategorised), guesses: Number(l.guesses), overBudget: categories.filter(c => c.state === 'over' && !c.archived).length },
    };
  }

  /** One month's money in and out by category. Transfers are left out, as everywhere the budget counts spending. */
  async monthActuals(month: string): Promise<MonthActuals> {
    const { start, end } = monthBounds(month);
    // By category from the allocations, so a split transaction counts in each of its categories; counted once from the
    // transactions themselves.
    const [byCategory, counts] = await Promise.all([
      this.pool.query<{ category_id: string; inn: string; out: string }>(
        `SELECT category_id, COALESCE(SUM(amount_cents) FILTER (WHERE amount_cents > 0), 0)::text AS inn,
                COALESCE(-SUM(amount_cents) FILTER (WHERE amount_cents < 0), 0)::text AS out
         FROM budget_allocations a WHERE category_id IS NOT NULL AND txn_date >= $1 AND txn_date < $2 AND ${counted('a')}
         GROUP BY category_id`,
        [start, end]),
      this.pool.query<{ n: string; loose: string }>(
        `SELECT count(*)::text AS n, count(*) FILTER (WHERE source IS NULL)::text AS loose
         FROM budget_transactions WHERE txn_date >= $1 AND txn_date < $2 AND ${COUNTED}`,
        [start, end]),
    ]);
    const categories: MonthActuals['categories'] = new Map();
    for (const r of byCategory.rows) categories.set(r.category_id, { inCents: Number(r.inn), outCents: Number(r.out) });
    return { month, categories, transactions: Number(counts.rows[0]!.n), uncategorised: Number(counts.rows[0]!.loose) };
  }

  // -- money in and out over time ---------------------------------------------------------------------------------

  /** Money out and in, whatever its category. What is labelled a transfer is left out; what is not yet is included. */
  async trend(asOf: string): Promise<BudgetTrend> {
    const at = new Date(`${asOf}T00:00:00Z`);
    if (!DAY.test(asOf) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== asOf) throw new BudgetError('asOf must be a YYYY-MM-DD date');
    const [y, m0, d] = [at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()];
    const first = (await this.pool.query<{ day: string | null }>(`SELECT to_char(min(txn_date), 'YYYY-MM-DD') AS day FROM budget_transactions`)).rows[0]!.day;
    const { rows } = await this.pool.query<{ month: string; out: string; inn: string }>(
      `SELECT to_char(txn_date, 'YYYY-MM') AS month,
              COALESCE(-SUM(amount_cents) FILTER (WHERE amount_cents < 0), 0)::text AS out,
              COALESCE(SUM(amount_cents) FILTER (WHERE amount_cents > 0), 0)::text AS inn
       FROM budget_transactions WHERE txn_date >= $1 AND txn_date <= $2 AND ${COUNTED} GROUP BY 1`,
      [isoDay(y, m0 - 23, 1), asOf],
    );
    const byMonth = new Map(rows.map(r => [r.month, r]));
    const months: BudgetTrend['months'] = [];
    for (let back = 23; back >= 0; back--) {
      const month = isoDay(y, m0 - back, 1).slice(0, 7);
      if (!first || month < first.slice(0, 7)) continue;
      months.push({ month, outCents: Number(byMonth.get(month)?.out ?? 0), inCents: Number(byMonth.get(month)?.inn ?? 0) });
    }
    const spent = async (from: string, to: string): Promise<number> => Number((await this.pool.query<{ out: string }>(
      `SELECT COALESCE(-SUM(amount_cents) FILTER (WHERE amount_cents < 0), 0)::text AS out FROM budget_transactions
       WHERE txn_date >= $1 AND txn_date <= $2 AND ${COUNTED}`,
      [from, to])).rows[0]!.out);
    const compare = async (current: [string, string], previous: [string, string]): Promise<PeriodCompare> => ({
      currentCents: await spent(...current),
      previousCents: first !== null && first <= previous[0] ? await spent(...previous) : null,
    });
    return {
      asOf, firstDate: first, months,
      monthToDate: await compare([isoDay(y, m0, 1), asOf], [isoDay(y, m0 - 1, 1), clampedDay(y, m0 - 1, d)]),
      lastMonth: await compare([isoDay(y, m0 - 1, 1), isoDay(y, m0, 0)], [isoDay(y, m0 - 2, 1), isoDay(y, m0 - 1, 0)]),
      yearToDate: await compare([isoDay(y, 0, 1), asOf], [isoDay(y - 1, 0, 1), clampedDay(y - 1, m0, d)]),
    };
  }

  // -- rules (one YAML document) ---------------------------------------------------------------------------------

  async getRules(): Promise<{ yaml: string; updatedAt: string | null }> {
    const stored = await readRulesText(this.pool);
    return { yaml: stored.yaml, updatedAt: stored.updatedAt?.toISOString() ?? null };
  }

  /** Saves the owner's rules and applies them. `changed` is how many transactions they re-categorised. */
  async putRules(source: unknown): Promise<{ updatedAt: string; changed: number }> {
    if (typeof source !== 'string') throw new BudgetError('yaml must be text');
    if (Buffer.byteLength(source) > MAX_RULES_BYTES) throw new BudgetError(`The rules are larger than ${MAX_RULES_BYTES / 1024} KB`);
    try {
      parseRules(source);
    } catch (err) {
      if (err instanceof RulesError) throw new BudgetError(err.message);
      throw err;
    }
    return this.inTransaction(async db => {
      const updatedAt = await writeRulesText(db, source);
      return { updatedAt: updatedAt.toISOString(), changed: await applyRules(db) };
    });
  }

  /**
   * The owner's approval of categories, one per transaction. With `remember`, the choice becomes a rule for the
   * merchant, which then applies to its other transactions the owner has not chosen for. All of it, or none.
   * `alsoChanged` counts those others; `notRemembered` those asked to be remembered that could not be.
   */
  async approve(items: Array<{ id: string; categoryId: string; remember: boolean }>): Promise<{ updated: number; alsoChanged: number; notRemembered: number }> {
    if (items.length === 0 || items.length > 500) throw new BudgetError('Choose between 1 and 500 transactions');
    return this.inTransaction(async db => {
      const { rows: categories } = await db.query<{ id: string; name: string }>(
        'SELECT id, name FROM budget_categories WHERE id = ANY($1::uuid[]) AND archived_at IS NULL', [items.map(i => i.categoryId)]);
      const names = new Map(categories.map(c => [c.id, c.name]));
      const stored = await readRulesText(db, true);
      let rules = stored.yaml;
      const merchants = new Set<string>();
      let notRemembered = 0;
      await removeTransfers(db, items.map(i => i.id));
      await db.query('DELETE FROM budget_transaction_splits WHERE transaction_id = ANY($1::uuid[])', [items.map(i => i.id)]);
      for (const item of items) {
        const name = names.get(item.categoryId);
        if (name === undefined) throw new BudgetError('No such category', 'not_found');
        const done = await db.query<{ payee: string; description: string; amount_cents: number }>(
          `UPDATE budget_transactions SET category_id = $2, source = 'you', rule_id = NULL, confidence = NULL, split = false WHERE id = $1
           RETURNING payee, description, amount_cents`, [item.id, item.categoryId]);
        const t = done.rows[0];
        if (!t) throw new BudgetError('No such transaction', 'not_found');
        if (!item.remember) continue;
        const key = merchantKey(t.payee || t.description);
        try {
          if (!key) throw new RulesError('no merchant name');
          const next = withPayeeRule(rules, key, directionOf(t.amount_cents), name);
          if (Buffer.byteLength(next) > MAX_RULES_BYTES) throw new RulesError('full');
          rules = next;
          merchants.add(key);
        } catch (err) {
          // The category is still saved; the owner is told the rule was not.
          if (!(err instanceof RulesError)) throw err;
          notRemembered += 1;
        }
      }
      let alsoChanged = 0;
      if (merchants.size > 0) {
        await writeRulesText(db, rules);
        alsoChanged = await applyRules(db, merchants);
      }
      return { updated: items.length, alsoChanged, notRemembered };
    });
  }

  private async inTransaction<T>(work: (db: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await lockRules(client);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw archivedConflict(err);
    } finally {
      client.release();
    }
  }
}
