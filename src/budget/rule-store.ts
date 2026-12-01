// rule-store.ts — the stored rules and what they do to transactions.
//
// One invariant: a transaction categorised by a rule (source "rule") shows what the rules say now. A category the owner
// chose (source "you") is never changed by a rule. Owner-only data.

import type { DbPool } from '../db/connection.js';
import { MAX_RULES_BYTES, matchRule, merchantKey, parseRules, ruleLabel, withCategoryRenamed, type Rule } from './rules.js';

export type Queryable = Pick<DbPool, 'query'>;

export async function readRulesText(db: Queryable, lock = false): Promise<{ yaml: string; updatedAt: Date | null }> {
  const { rows } = await db.query<{ yaml: string; updated_at: Date }>(`SELECT yaml, updated_at FROM budget_rules WHERE id = 1${lock ? ' FOR UPDATE' : ''}`);
  return rows[0] ? { yaml: rows[0].yaml, updatedAt: rows[0].updated_at } : { yaml: '', updatedAt: null };
}

export async function writeRulesText(db: Queryable, text: string): Promise<Date> {
  const { rows } = await db.query<{ updated_at: Date }>(
    `INSERT INTO budget_rules (id, yaml) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET yaml = EXCLUDED.yaml, updated_at = now() RETURNING updated_at`, [text]);
  return rows[0]!.updated_at;
}

/** The stored rules; none if what is stored does not read as rules (saved before they were checked). */
export async function loadRules(db: Queryable): Promise<Rule[]> {
  const { yaml } = await readRulesText(db);
  try {
    return parseRules(yaml);
  } catch {
    // Importing must not fail on a bad document. The Rules tab shows what is wrong when it is next saved.
    return [];
  }
}

/** Open categories by lower-cased name: the only ones a rule can put a transaction in. */
export async function openCategoryIds(db: Queryable): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; name: string }>('SELECT id, name FROM budget_categories WHERE archived_at IS NULL');
  return new Map(rows.map(r => [r.name.toLowerCase(), r.id]));
}

/** One writer of the rules at a time, even before there is a row to lock. Call inside a transaction. */
export async function lockRules(db: Queryable): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtext('budget_rules'))`);
}

export interface RuleRow {
  id: string; payee: string; description: string; amount_cents: number; category_id: string | null; source: string | null; rule_id: string | null;
}

/** Every transaction the rules may decide: those whose category the owner has not chosen, and that are not transfers. */
export async function ruleRows(db: Queryable): Promise<RuleRow[]> {
  const { rows } = await db.query<RuleRow>(
    `SELECT id, payee, description, amount_cents, category_id, source, rule_id FROM budget_transactions
     WHERE source IS DISTINCT FROM 'you' AND NOT transfer`);
  return rows;
}

/**
 * What these rules would change. A matching rule sets its category. A transaction whose rule is gone goes back to
 * uncategorised. One whose rule names an archived or unknown category is left as it is.
 */
export function planRules(rows: RuleRow[], rules: Rule[], categories: Map<string, string>, merchants?: Set<string>): {
  set: Array<{ categoryId: string; ruleId: string; ids: string[] }>; clear: string[];
} {
  const set = new Map<string, { categoryId: string; ruleId: string; ids: string[] }>();
  const clear: string[] = [];
  for (const t of rows) {
    const key = merchantKey(t.payee || t.description);
    if (merchants && !merchants.has(key)) continue;
    const rule = matchRule(rules, key, t.amount_cents);
    if (!rule) {
      if (t.source === 'rule') clear.push(t.id);
      continue;
    }
    const categoryId = categories.get(rule.category.toLowerCase());
    const ruleId = ruleLabel(rule);
    if (!categoryId || (t.source === 'rule' && t.category_id === categoryId && t.rule_id === ruleId)) continue;
    const group = set.get(`${categoryId} ${ruleId}`) ?? { categoryId, ruleId, ids: [] };
    group.ids.push(t.id);
    set.set(`${categoryId} ${ruleId}`, group);
  }
  return { set: [...set.values()], clear };
}

/**
 * Brings every transaction the owner has not chosen a category for into line with the rules, or only those of
 * `merchants`. Returns how many changed.
 */
export async function applyRules(db: Queryable, merchants?: Set<string>): Promise<number> {
  const [rules, categories, rows] = await Promise.all([loadRules(db), openCategoryIds(db), ruleRows(db)]);
  const { set, clear } = planRules(rows, rules, categories, merchants);
  let changed = 0;
  for (const g of set) {
    // Checked again in the statement: the owner may have chosen one while this ran.
    const done = await db.query(
      `UPDATE budget_transactions SET category_id = $2, source = 'rule', rule_id = $3, confidence = NULL
       WHERE id = ANY($1::uuid[]) AND source IS DISTINCT FROM 'you' AND NOT transfer`, [g.ids, g.categoryId, g.ruleId]);
    changed += done.rowCount ?? 0;
  }
  if (clear.length) {
    const done = await db.query(
      `UPDATE budget_transactions SET category_id = NULL, source = NULL, rule_id = NULL, confidence = NULL WHERE id = ANY($1::uuid[]) AND source = 'rule'`, [clear]);
    changed += done.rowCount ?? 0;
  }
  return changed;
}

/** Keeps rules pointing at a category when it is renamed. A document that cannot be rewritten is left alone. */
export async function renameCategoryInRules(db: Queryable, from: string, to: string): Promise<void> {
  const { yaml } = await readRulesText(db, true);
  let next: string | null;
  try {
    next = withCategoryRenamed(yaml, from, to);
  } catch {
    return;
  }
  if (next !== null && Buffer.byteLength(next) <= MAX_RULES_BYTES) await writeRulesText(db, next);
}
