// transfer-store.ts — money moved between the owner's own accounts, and what of it was saved (ADR-080).
//
// A transfer is a label on a transaction: it has no category and names the other account, or says the money came from or
// went outside Curia. When both sides are stored they point at each other. Nothing is labelled unless the owner chooses
// or confirms it; suggestions are worked out when asked for and never stored. Owner-only data.

import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { BudgetError, type BudgetPlan } from './budget-store.js';
import { directionOf, mentionsMovingMoney, merchantKey } from './rules.js';
import { lockRules, type Queryable } from './rule-store.js';

/** The two sides of a transfer are looked for this many days apart. */
export const TRANSFER_DAYS = 5;
const MAX_ITEMS = 500;

/** The other side of a transfer, where it is stored. */
export interface TransferSide { id: string; account: string; date: string; amountCents: number }

export interface TransferSuggestion {
  transactionId: string;
  /** The other account; null: outside Curia. */
  account: string | null;
  peer: TransferSide | null;
}

export interface TransferChoice { account: string | null; peerId: string | null }

export interface SavingsAccount { account: string; categoryId: string | null; insideOnly: boolean }

export interface SavingsProgress {
  month: string;
  categories: Array<{
    categoryId: string;
    name: string;
    accounts: string[];
    /** Null when nothing is planned for the month. */
    plannedCents: number | null;
    savedCents: number;
    /** January through `month`. */
    yearPlannedCents: number;
    yearSavedCents: number;
  }>;
}

/** Every account that can be one side of a transfer: on a transaction, imported from a bank, or kept by hand. */
const ACCOUNTS = `SELECT account AS name FROM budget_transactions
  UNION SELECT label FROM budget_bank_account_history WHERE link_id IS NOT NULL AND NOT blocked
  UNION SELECT name FROM budget_accounts WHERE link_id IS NULL`;

/** Accounts for which an equal amount arriving or leaving is likely a transfer: savings and cards. */
const LIKELY = `SELECT account AS name FROM budget_savings_accounts
  UNION SELECT h.label FROM budget_bank_account_history h JOIN budget_accounts a ON a.external_id = h.external_id
    WHERE a.type IN ('credit_card', 'line_of_credit')`;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const dayGap = (a: string, b: string): number => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

interface Row {
  id: string; account: string; date: string; payee: string; description: string; amount_cents: number;
  transfer: boolean; transfer_account: string | null; transfer_peer_id: string | null;
}
const ROW = (t: string): string => `${t}.id, ${t}.account, to_char(${t}.txn_date, 'YYYY-MM-DD') AS date, ${t}.payee, ${t}.description,
  ${t}.amount_cents, ${t}.transfer, ${t}.transfer_account, ${t}.transfer_peer_id`;
const side = (r: Row): TransferSide => ({ id: r.id, account: r.account, date: r.date, amountCents: r.amount_cents });

/**
 * Takes the transfer label off these transactions and off their other sides, and gives each the category it had. One
 * whose category has since been archived is left uncategorised. Returns how many changed.
 */
export async function removeTransfers(db: Queryable, ids: string[]): Promise<number> {
  // Those that were split before: their parts come back, unless a category of theirs has since been archived.
  const wasSplit = await db.query<{ id: string; parts: Array<{ category_id: string; amount_cents: number; note: string }> }>(
    `SELECT x.id, x.before_transfer -> 'parts' AS parts FROM budget_transactions x
     WHERE x.transfer AND (x.id = ANY($1::uuid[]) OR x.transfer_peer_id = ANY($1::uuid[])) AND x.before_transfer ? 'parts'
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x.before_transfer -> 'parts') p
                       LEFT JOIN budget_categories c ON c.id = (p ->> 'category_id')::uuid AND c.archived_at IS NULL WHERE c.id IS NULL)`,
    [ids]);
  const done = await db.query(
    `UPDATE budget_transactions t SET transfer = false, transfer_account = NULL, transfer_peer_id = NULL, before_transfer = NULL,
       category_id = s.category,
       source = CASE WHEN s.category IS NULL THEN NULL ELSE t.before_transfer ->> 'source' END,
       rule_id = CASE WHEN s.category IS NULL THEN NULL ELSE t.before_transfer ->> 'rule_id' END,
       confidence = CASE WHEN s.category IS NULL THEN NULL ELSE (t.before_transfer ->> 'confidence')::numeric END
     FROM (SELECT x.id, c.id AS category FROM budget_transactions x
           LEFT JOIN budget_categories c ON c.id = (x.before_transfer ->> 'category_id')::uuid AND c.archived_at IS NULL
           WHERE x.transfer AND (x.id = ANY($1::uuid[]) OR x.transfer_peer_id = ANY($1::uuid[]))) s
     WHERE t.id = s.id`, [ids]);
  for (const t of wasSplit.rows) {
    await db.query(`UPDATE budget_transactions SET split = true, source = 'you' WHERE id = $1`, [t.id]);
    await db.query(
      `INSERT INTO budget_transaction_splits (transaction_id, position, category_id, amount_cents, note)
       SELECT $1, p.position - 1, p.category_id, p.amount_cents, p.note
       FROM unnest($2::uuid[], $3::int[], $4::text[]) WITH ORDINALITY AS p (category_id, amount_cents, note, position)`,
      [t.id, t.parts.map(p => p.category_id), t.parts.map(p => p.amount_cents), t.parts.map(p => p.note)]);
  }
  return done.rowCount ?? 0;
}

const mustBeId = (v: unknown): string => {
  if (typeof v !== 'string' || !isUuid(v)) throw new BudgetError('No such transaction', 'not_found');
  return v;
};

function choiceOf(v: { account?: unknown; peerId?: unknown }): TransferChoice {
  const { account, peerId } = v;
  if (account !== null && (typeof account !== 'string' || !account)) throw new BudgetError('account must be an account name, or null for outside Curia');
  if (peerId !== undefined && peerId !== null && account === null) throw new BudgetError('A transfer from outside Curia has no other side');
  return { account, peerId: peerId === undefined || peerId === null ? null : mustBeId(peerId) };
}

export class TransferStore {
  constructor(private readonly pool: DbPool, private readonly planner: { planRange(from: string, to: string): Promise<BudgetPlan> }) {}

  async accounts(): Promise<string[]> {
    const { rows } = await this.pool.query<{ name: string }>(`SELECT name FROM (${ACCOUNTS}) a ORDER BY lower(name), name`);
    return rows.map(r => r.name);
  }

  // -- labelling -------------------------------------------------------------------------------------------------

  /** Stored transactions that could be the other side of one, in one account: the opposite amount within a few days. */
  async matches(id: string, account: unknown): Promise<TransferSide[]> {
    mustBeId(id);
    if (typeof account !== 'string' || !account) throw new BudgetError('account must be an account name');
    const { rows } = await this.pool.query<Row>(
      `SELECT ${ROW('p')} FROM budget_transactions t JOIN budget_transactions p
         ON p.amount_cents = -t.amount_cents AND p.account <> t.account
        AND p.txn_date BETWEEN t.txn_date - $3::int AND t.txn_date + $3::int
       WHERE t.id = $1 AND p.account = $2 AND t.amount_cents <> 0
         AND (NOT p.transfer OR p.transfer_peer_id = t.id OR (p.transfer_peer_id IS NULL AND p.transfer_account = t.account))
       ORDER BY abs(p.txn_date - t.txn_date), p.txn_date, p.id`, [id, account, TRANSFER_DAYS]);
    return rows.map(side);
  }

  async label(id: string, input: { account?: unknown; peerId?: unknown }): Promise<void> {
    const items = [{ id: mustBeId(id), ...choiceOf(input) }];
    await this.write(db => this.apply(db, items));
  }

  /** Labels several at once, as suggested: all of them, or none. */
  async confirm(input: unknown): Promise<number> {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_ITEMS) throw new BudgetError(`Choose between 1 and ${MAX_ITEMS} transfers`);
    const items = input.map((v: { id?: unknown; account?: unknown; peerId?: unknown }) => ({ id: mustBeId(v?.id), ...choiceOf(v) }));
    // Two suggested rows are often the two sides of one transfer: label it once.
    const taken = new Set<string>();
    const once = items.filter(item => {
      if (taken.has(item.id)) return false;
      if (item.peerId && taken.has(item.peerId)) throw new BudgetError('Two of those use the same transaction', 'conflict');
      taken.add(item.id);
      if (item.peerId) taken.add(item.peerId);
      return true;
    });
    await this.write(db => this.apply(db, once));
    return once.length;
  }

  /** Takes the label off a transaction and its other side. */
  async remove(id: string): Promise<void> {
    mustBeId(id);
    await this.write(async db => {
      if (!await removeTransfers(db, [id])) throw new BudgetError('That is not labelled a transfer', 'not_found');
    });
  }

  /** One change at a time: not while rules are being applied, nor while an expense report is being submitted. */
  private async write(work: (db: Queryable) => Promise<void>): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await lockRules(client);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('books_expenses'))`);
      await work(client);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async apply(db: Queryable, items: Array<{ id: string } & TransferChoice>): Promise<void> {
    const ids = items.flatMap(i => (i.peerId ? [i.id, i.peerId] : [i.id]));
    const reported = await db.query<{ number: number }>(
      `SELECT DISTINCT r.number FROM expense_report_lines l JOIN expense_reports r ON r.id = l.report_id
       WHERE r.status = 'submitted' AND l.transaction_id = ANY($1::uuid[]) ORDER BY r.number`, [ids]);
    if (reported.rows.length) {
      throw new BudgetError(`That is on submitted expense report #${reported.rows.map(r => r.number).join(', #')}: reopen it first`, 'conflict');
    }
    const known = new Set((await db.query<{ name: string }>(ACCOUNTS)).rows.map(r => r.name));
    for (const item of items) {
      const find = async (id: string): Promise<Row> => {
        const { rows } = await db.query<Row>(`SELECT ${ROW('t')} FROM budget_transactions t WHERE id = $1 FOR UPDATE`, [id]);
        if (!rows[0]) throw new BudgetError('No such transaction', 'not_found');
        return rows[0];
      };
      const row = await find(item.id);
      if (row.amount_cents === 0) throw new BudgetError('A transaction of nothing cannot be a transfer');
      if (item.account !== null && !known.has(item.account)) throw new BudgetError('No such account', 'not_found');
      if (item.account === row.account) throw new BudgetError('A transfer is between two different accounts');
      const peer = item.peerId === null ? null : await find(item.peerId);
      if (peer) {
        // Free, already paired with this one, or waiting for exactly this side.
        const free = !peer.transfer || peer.transfer_peer_id === row.id || (peer.transfer_peer_id === null && peer.transfer_account === row.account);
        if (!free || peer.account !== item.account || peer.amount_cents !== -row.amount_cents || dayGap(peer.date, row.date) > TRANSFER_DAYS) {
          throw new BudgetError('Those two are not the sides of one transfer: reload and choose again', 'conflict');
        }
      }
      // Whatever this one was paired with before is let go.
      if (row.transfer && row.transfer_peer_id !== item.peerId) await removeTransfers(db, [row.id]);
      await this.mark(db, row.id, item.account, item.peerId);
      if (peer) await this.mark(db, peer.id, row.account, row.id);
    }
  }

  /** Writes the label, keeping the category the transaction had before it first became a transfer. */
  private async mark(db: Queryable, id: string, account: string | null, peerId: string | null): Promise<void> {
    await db.query(
      `UPDATE budget_transactions SET
         before_transfer = CASE WHEN transfer THEN before_transfer
           WHEN split THEN jsonb_build_object('parts', (SELECT jsonb_agg(jsonb_build_object('category_id', s.category_id,
             'amount_cents', s.amount_cents, 'note', s.note) ORDER BY s.position) FROM budget_transaction_splits s WHERE s.transaction_id = $1))
           WHEN category_id IS NULL THEN NULL
           ELSE jsonb_build_object('category_id', category_id, 'source', source, 'rule_id', rule_id, 'confidence', confidence) END,
         transfer = true, transfer_account = $2, transfer_peer_id = $3, category_id = NULL, source = NULL, rule_id = NULL, confidence = NULL,
         split = false
       WHERE id = $1`, [id, account, peerId]);
    // A split's parts are kept in before_transfer, and come back if the label is taken off.
    await db.query('DELETE FROM budget_transaction_splits WHERE transaction_id = $1', [id]);
  }

  // -- suggestions -----------------------------------------------------------------------------------------------

  /**
   * For transactions waiting for a category: the transfer each looks like. First the opposite amount in another account
   * within a few days, where the wording or the accounts say money moved; then a one-sided transfer the owner has
   * labelled before for the same payee. A transaction the owner categorised is never part of a suggestion.
   */
  async suggestions(month?: string): Promise<TransferSuggestion[]> {
    if (month !== undefined && !MONTH.test(month)) throw new BudgetError('month must be YYYY-MM');
    const waiting = (t: string): string => `NOT ${t}.transfer AND (${t}.source IS NULL OR ${t}.source = 'agent_guess')
      AND NOT budget_set_aside(${t}.account, ${t}.source, ${t}.transfer) AND ${t}.amount_cents <> 0`;
    const inMonth = (t: string): string => (month ? `AND to_char(${t}.txn_date, 'YYYY-MM') = $2` : 'AND $2::text IS NULL');
    const [pairs, likely, open, history] = await Promise.all([
      this.pool.query<{ a: Row; b: Row }>(
        `SELECT to_jsonb(a_) AS a, to_jsonb(b_) AS b
         FROM budget_transactions t
         JOIN budget_transactions p ON p.amount_cents = -t.amount_cents AND p.account <> t.account
          AND p.txn_date BETWEEN t.txn_date - $1::int AND t.txn_date + $1::int
         CROSS JOIN LATERAL (SELECT ${ROW('t')}) a_
         CROSS JOIN LATERAL (SELECT ${ROW('p')}) b_
         WHERE ${waiting('t')} ${inMonth('t')} AND p.source IS DISTINCT FROM 'you'
           AND (NOT p.transfer OR (p.transfer_peer_id IS NULL AND p.transfer_account = t.account))`, [TRANSFER_DAYS, month ?? null]),
      this.pool.query<{ name: string }>(LIKELY),
      this.pool.query<Row>(
        `SELECT ${ROW('t')} FROM budget_transactions t WHERE ${waiting('t')} ${inMonth('t')} AND $1::int > 0
         ORDER BY t.txn_date DESC, t.id`, [TRANSFER_DAYS, month ?? null]),
      this.pool.query<Row>(
        `SELECT ${ROW('t')} FROM budget_transactions t WHERE t.transfer AND t.transfer_peer_id IS NULL ORDER BY t.txn_date DESC, t.id`),
    ]);
    const savingsOrCard = new Set(likely.rows.map(r => r.name));
    const words = (r: Row): boolean => mentionsMovingMoney(`${r.payee} ${r.description}`);
    const waitingIds = new Set(open.rows.map(r => r.id));
    const ranked = pairs.rows
      .filter(({ a, b }) => words(a) || words(b) || savingsOrCard.has(a.account) || savingsOrCard.has(b.account))
      .map(({ a, b }) => ({ a, b, gap: dayGap(a.date, b.date), said: Number(words(a)) + Number(words(b)) }))
      .sort((x, y) => x.gap - y.gap || y.said - x.said || x.a.date.localeCompare(y.a.date) || x.a.id.localeCompare(y.a.id) || x.b.id.localeCompare(y.b.id));

    const out = new Map<string, TransferSuggestion>();
    const used = new Set<string>();
    for (const { a, b } of ranked) {
      if (used.has(a.id) || used.has(b.id)) continue;
      used.add(a.id);
      used.add(b.id);
      out.set(a.id, { transactionId: a.id, account: b.account, peer: side(b) });
      if (waitingIds.has(b.id)) out.set(b.id, { transactionId: b.id, account: a.account, peer: side(a) });
    }
    const key = (r: Row): string => {
      const merchant = merchantKey(r.payee || r.description);
      return merchant ? `${r.account}\u0000${merchant}\u0000${directionOf(r.amount_cents)}` : '';
    };
    const before = new Map<string, string | null>();
    for (const r of history.rows) {
      const k = key(r);
      if (k && !before.has(k)) before.set(k, r.transfer_account);
    }
    for (const r of open.rows) {
      const k = key(r);
      if (!used.has(r.id) && k && before.has(k)) out.set(r.id, { transactionId: r.id, account: before.get(k)!, peer: null });
    }
    return [...out.values()];
  }

  // -- savings ---------------------------------------------------------------------------------------------------

  async savingsAccounts(): Promise<SavingsAccount[]> {
    const { rows } = await this.pool.query<{ account: string; category_id: string | null; inside_only: boolean | null }>(
      // Only a choice that still counts is shown: an account left on a closed or retyped category is free to give away.
      `SELECT n.name AS account, s.category_id, s.inside_only
       FROM (SELECT name FROM (${ACCOUNTS}) a) n
       LEFT JOIN (SELECT m.* FROM budget_savings_accounts m
                  JOIN budget_categories c ON c.id = m.category_id AND c.kind = 'savings' AND c.archived_at IS NULL) s ON s.account = n.name
       ORDER BY lower(n.name), n.name`);
    return rows.map(r => ({ account: r.account, categoryId: r.category_id, insideOnly: r.inside_only ?? false }));
  }

  /** Counts an account towards a savings category, or towards none. */
  async setSavingsAccount(input: { account?: unknown; categoryId?: unknown; insideOnly?: unknown }): Promise<void> {
    const { account, categoryId } = input;
    if (typeof account !== 'string' || !account) throw new BudgetError('account must be an account name');
    if (categoryId === null) {
      await this.pool.query('DELETE FROM budget_savings_accounts WHERE account = $1', [account]);
      return;
    }
    if (typeof categoryId !== 'string' || !isUuid(categoryId)) throw new BudgetError('categoryId must be a category id, or null');
    const category = await this.pool.query<{ kind: string }>('SELECT kind FROM budget_categories WHERE id = $1 AND archived_at IS NULL', [categoryId]);
    if (!category.rows[0]) throw new BudgetError('No such category', 'not_found');
    if (category.rows[0].kind !== 'savings') throw new BudgetError('Only a savings category can have accounts counting towards it');
    if (!(await this.accounts()).includes(account)) throw new BudgetError('No such account', 'not_found');
    await this.pool.query(
      `INSERT INTO budget_savings_accounts (account, category_id, inside_only) VALUES ($1, $2, $3)
       ON CONFLICT (account) DO UPDATE SET category_id = EXCLUDED.category_id, inside_only = EXCLUDED.inside_only`,
      [account, categoryId, input.insideOnly === true]);
  }

  /**
   * What was planned and what was saved, for a month and for its year so far. Saved is transfers into a category's
   * accounts, less transfers out of them, plus money categorised straight into it from other accounts.
   */
  async progress(month: string): Promise<SavingsProgress> {
    if (!MONTH.test(month)) throw new BudgetError('month must be YYYY-MM');
    const first = `${month.slice(0, 4)}-01`;
    const [plan, accounts, saved] = await Promise.all([
      this.planner.planRange(first, month),
      this.pool.query<{ account: string; category_id: string }>('SELECT account, category_id FROM budget_savings_accounts ORDER BY lower(account)'),
      this.pool.query<{ category_id: string; month: string; cents: string }>(
        // A transfer is counted once, from the money-out side when both are stored.
        `WITH moves AS (
           SELECT to_char(txn_date, 'YYYY-MM') AS month, abs(amount_cents) AS cents,
                  CASE WHEN amount_cents < 0 THEN account ELSE transfer_account END AS from_account,
                  CASE WHEN amount_cents < 0 THEN transfer_account ELSE account END AS to_account
           FROM budget_transactions
           WHERE transfer AND (transfer_peer_id IS NULL OR amount_cents < 0)
             AND txn_date >= $1::date AND txn_date < ($2::date + interval '1 month')
         )
         SELECT category_id, month, sum(cents)::text AS cents FROM (
           SELECT s.category_id, m.month, m.cents FROM moves m JOIN budget_savings_accounts s ON s.account = m.to_account
           UNION ALL
           SELECT s.category_id, m.month, -m.cents FROM moves m JOIN budget_savings_accounts s ON s.account = m.from_account
           UNION ALL
           SELECT t.category_id, to_char(t.txn_date, 'YYYY-MM'), -t.amount_cents
           FROM budget_allocations t JOIN budget_categories c ON c.id = t.category_id AND c.kind = 'savings'
           WHERE t.amount_cents < 0 AND t.txn_date >= $1::date AND t.txn_date < ($2::date + interval '1 month')
             AND NOT EXISTS (SELECT 1 FROM budget_savings_accounts s WHERE s.account = t.account AND s.category_id = t.category_id)
         ) all_moves GROUP BY category_id, month`, [`${first}-01`, `${month}-01`]),
    ]);
    const by = new Map(saved.rows.map(r => [`${r.category_id} ${r.month}`, Number(r.cents)]));
    return {
      month,
      categories: plan.categories.filter(c => c.kind === 'savings').map(c => {
        const amounts = plan.months.map((m, i) => ({ planned: c.amounts[i]?.cents ?? null, saved: by.get(`${c.categoryId} ${m}`) ?? 0 }));
        const now = amounts[amounts.length - 1]!;
        return {
          categoryId: c.categoryId,
          name: c.name,
          accounts: accounts.rows.filter(a => a.category_id === c.categoryId).map(a => a.account),
          plannedCents: now.planned,
          savedCents: now.saved,
          yearPlannedCents: amounts.reduce((sum, a) => sum + (a.planned ?? 0), 0),
          yearSavedCents: amounts.reduce((sum, a) => sum + a.saved, 0),
        };
      }),
    };
  }
}
