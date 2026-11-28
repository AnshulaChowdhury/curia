// label-store.ts — the owner's labels ("Joint", a name) and what carries them: accounts and budget categories, one label
// each at most. Owner-only data.
//
// A bank or file-imported account is known by the name on its transactions, so that name is what is labelled. A
// hand-kept asset or debt carries its label on its own row.

import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { BudgetError } from './budget-store.js';

export const MAX_LABEL_NAME = 40;

export interface BudgetLabel {
  id: string;
  name: string;
  /** How many accounts and hand-kept entries, and how many categories, carry it. */
  accounts: number;
  categories: number;
}

/** One account as the owner sees it. `id` is set for a hand-kept entry; the others are named by `name`. */
export interface LabelledAccount {
  source: 'bank' | 'file' | 'manual';
  id: string | null;
  name: string;
  labelId: string | null;
}

interface LabelRow { id: string; name: string; accounts: string; categories: string }
const toLabel = (r: LabelRow): BudgetLabel => ({ id: r.id, name: r.name, accounts: Number(r.accounts), categories: Number(r.categories) });
const LABELS = `SELECT l.id, l.name,
    ((SELECT count(*) FROM budget_account_labels a WHERE a.label_id = l.id)
      + (SELECT count(*) FROM budget_accounts e WHERE e.label_id = l.id))::text AS accounts,
    (SELECT count(*) FROM budget_categories c WHERE c.label_id = l.id)::text AS categories
  FROM budget_labels l`;

/** Every account name in use: on a transaction, or belonging to a connected bank account that is imported. */
const ACCOUNT_NAMES = `SELECT account AS name FROM budget_transactions
  UNION SELECT label FROM budget_bank_account_history WHERE link_id IS NOT NULL AND NOT blocked`;

function cleanName(v: unknown): string {
  const name = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > MAX_LABEL_NAME) throw new BudgetError(`A label needs a name of 1 to ${MAX_LABEL_NAME} characters`);
  return name;
}

/** The label to set: an id, or null to take the label off. */
function labelRef(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== 'string' || !isUuid(v)) throw new BudgetError('labelId must be a label id, or null');
  return v;
}

/** A name already taken, or a label deleted while it was being put on something. */
function asCallerError(err: unknown): unknown {
  const code = (err as { code?: string }).code;
  if (code === '23505') return new BudgetError('A label with that name already exists', 'conflict');
  if (code === '23503') return new BudgetError('No such label', 'not_found');
  return err;
}

export class LabelStore {
  constructor(private readonly pool: DbPool) {}

  async list(): Promise<BudgetLabel[]> {
    const { rows } = await this.pool.query<LabelRow>(`${LABELS} ORDER BY lower(l.name), l.id`);
    return rows.map(toLabel);
  }

  async create(name: unknown): Promise<BudgetLabel> {
    try {
      const { rows } = await this.pool.query<{ id: string; name: string }>('INSERT INTO budget_labels (name) VALUES ($1) RETURNING id, name', [cleanName(name)]);
      return { ...rows[0]!, accounts: 0, categories: 0 };
    } catch (err) {
      throw asCallerError(err);
    }
  }

  /** A new name shows everywhere the label is: things point at the label, not at its name. */
  async rename(id: string, name: unknown): Promise<BudgetLabel> {
    try {
      const done = await this.pool.query('UPDATE budget_labels SET name = $2 WHERE id = $1', [id, cleanName(name)]);
      if (!done.rowCount) throw new BudgetError('No such label', 'not_found');
    } catch (err) {
      throw asCallerError(err);
    }
    return toLabel((await this.pool.query<LabelRow>(`${LABELS} WHERE l.id = $1`, [id])).rows[0]!);
  }

  /** Whatever carried the label is left without one. */
  async delete(id: string): Promise<void> {
    const done = await this.pool.query('DELETE FROM budget_labels WHERE id = $1', [id]);
    if (!done.rowCount) throw new BudgetError('No such label', 'not_found');
  }

  async accounts(): Promise<LabelledAccount[]> {
    const [named, byHand] = await Promise.all([
      this.pool.query<{ name: string; bank: boolean; label_id: string | null }>(
        `SELECT n.name, EXISTS (SELECT 1 FROM budget_bank_account_history h WHERE h.label = n.name AND NOT h.blocked) AS bank, a.label_id
         FROM (${ACCOUNT_NAMES}) n LEFT JOIN budget_account_labels a ON a.account = n.name ORDER BY lower(n.name), n.name`),
      this.pool.query<{ id: string; name: string; label_id: string | null }>(
        'SELECT id, name, label_id FROM budget_accounts WHERE link_id IS NULL ORDER BY lower(name), id'),
    ]);
    return [
      ...named.rows.map(r => ({ source: r.bank ? 'bank' as const : 'file' as const, id: null, name: r.name, labelId: r.label_id })),
      ...byHand.rows.map(r => ({ source: 'manual' as const, id: r.id, name: r.name, labelId: r.label_id })),
    ];
  }

  /** Labels a bank or file-imported account, by the name on its transactions. */
  async setAccountLabel(account: unknown, labelId: unknown): Promise<void> {
    const label = labelRef(labelId);
    if (typeof account !== 'string') throw new BudgetError('account must be an account name');
    const known = await this.pool.query(`SELECT 1 FROM (${ACCOUNT_NAMES}) n WHERE n.name = $1`, [account]);
    if (!known.rowCount) throw new BudgetError('No such account', 'not_found');
    if (label === null) await this.pool.query('DELETE FROM budget_account_labels WHERE account = $1', [account]);
    else {
      await this.pool.query(
        `INSERT INTO budget_account_labels (account, label_id) VALUES ($1, $2)
         ON CONFLICT (account) DO UPDATE SET label_id = EXCLUDED.label_id`, [account, label],
      ).catch((err: unknown) => { throw asCallerError(err); });
    }
  }

  /** Labels a hand-kept asset or debt. */
  async setEntryLabel(id: string, labelId: unknown): Promise<void> {
    const done = await this.pool.query('UPDATE budget_accounts SET label_id = $2 WHERE id = $1 AND link_id IS NULL', [id, labelRef(labelId)])
      .catch((err: unknown) => { throw asCallerError(err); });
    if (!done.rowCount) throw new BudgetError('No such entry', 'not_found');
  }

  /** Labels a category, archived ones too: their past spending is still reported. */
  async setCategoryLabel(id: string, labelId: unknown): Promise<void> {
    const done = await this.pool.query('UPDATE budget_categories SET label_id = $2, updated_at = now() WHERE id = $1', [id, labelRef(labelId)])
      .catch((err: unknown) => { throw asCallerError(err); });
    if (!done.rowCount) throw new BudgetError('No such category', 'not_found');
  }
}
