// rule-proposals.ts — what the budget specialist may do with categorisation rules (ADR-074): read them with the
// merchants no rule covers, and propose changes. Only the owner's console applies a proposal, so nothing the assistant
// reads (bank text included) can change a rule or a transaction by itself.

import type { DbPool } from '../db/connection.js';
import { BudgetError } from './budget-store.js';
import { MAX_RULES_BYTES, RulesError, isGenericMerchant, matchRule, merchantKey, parseRules, sameMatch, withRuleChanges, directionOf, type Direction, type Rule, type RuleMatch } from './rules.js';
import { applyRules, lockRules, openCategoryIds, planRules, readRulesText, ruleRows, writeRulesText, type Queryable } from './rule-store.js';

export const MAX_RULE_CHANGES = 100;
/** Merchants listed in one reading. */
export const MERCHANT_PAGE = 60;

export interface RuleChange {
  action: 'add' | 'change' | 'remove';
  match: RuleMatch;
  /** The category the rule will name; null when it is removed. */
  category: string | null;
  /** The category the rule named when this was proposed; null for a new rule. */
  was: string | null;
  /** How many transactions this change would re-categorise or uncategorise, as proposed. */
  affects: number;
}

export interface RuleProposal { id: string; changes: RuleChange[]; createdAt: string; expiresAt: string }

export interface MerchantForAgent {
  /** As a `payee` rule would name it. */
  payee: string;
  direction: Direction;
  transactions: number;
  /** Dollars, all of this merchant's transactions in this direction together. */
  total: number;
  /** A bank description of one of them. */
  example: string;
  /** The category the owner chose for them: a name, "mixed" when they differ, null when they chose none. */
  ownerChose: string | null;
  /** True when the description says how money moved rather than what for: usually no rule should cover it. */
  generic: boolean;
}

export interface RulesForAgent {
  currency: 'CAD';
  categories: Array<{ name: string; type: string }>;
  rules: Rule[];
  /** Set when the stored rules do not read; nothing can be proposed until the owner fixes them. */
  problem?: string;
  /** Merchants no rule covers, most frequent first. */
  merchants: MerchantForAgent[];
  /** How many more follow: ask again with a larger `offset`. */
  more: number;
}

/** All the assistant may do with rules. It cannot apply a proposal. */
export interface BudgetRuleAssistant {
  read(input?: { search?: string; offset?: number }): Promise<RulesForAgent>;
  propose(conversationId: string, rules: unknown): Promise<RuleProposal>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const described = (m: RuleMatch): string => `${m.payee !== undefined ? `payee "${m.payee}"` : `contains "${m.contains}"`}${m.direction ? ` (${m.direction})` : ''}`;

/** One asked-for change, checked: which rule it is about, and the category it should name (null: remove it). */
function readWanted(raw: unknown): { match: RuleMatch; category: string | null } {
  if (!isObj(raw)) throw new BudgetError('Each rule must be an object');
  const payee = typeof raw['payee'] === 'string' ? merchantKey(raw['payee']) : '';
  const contains = typeof raw['contains'] === 'string' ? merchantKey(raw['contains']) : '';
  if (!payee === !contains) throw new BudgetError('Give each rule either "payee" or "contains", with some letters in it');
  // A short fragment would catch unrelated merchants.
  if (contains && contains.length < 3) throw new BudgetError(`"contains" needs at least three characters, not "${contains}"`);
  const direction = raw['direction'] ?? undefined;
  if (direction !== undefined && direction !== 'in' && direction !== 'out') throw new BudgetError('"direction" is "in" or "out"');
  const match: RuleMatch = { ...(payee ? { payee } : { contains }), ...(direction ? { direction } : {}) };
  if (raw['remove'] === true) return { match, category: null };
  const category = typeof raw['category'] === 'string' ? raw['category'].trim() : '';
  if (!category) throw new BudgetError(`${described(match)} needs a category, or remove: true`);
  return { match, category };
}

function currentRules(source: string): Rule[] {
  try {
    return parseRules(source);
  } catch (err) {
    if (err instanceof RulesError) throw new BudgetError(`The stored rules have a problem the owner has to fix on the Rules tab. ${err.message}`);
    throw err;
  }
}

const rewritten = (source: string, changes: Array<{ match: RuleMatch; category: string | null }>): string => {
  const next = withRuleChanges(source, changes);
  if (Buffer.byteLength(next) > MAX_RULES_BYTES) throw new BudgetError(`The rules would be larger than ${MAX_RULES_BYTES / 1024} KB`);
  return next;
};

/** How many transactions each change is responsible for re-categorising. */
async function countAffected(db: Queryable, before: Rule[], after: Rule[], changes: Array<{ match: RuleMatch }>): Promise<number[]> {
  const [rows, categories] = await Promise.all([ruleRows(db), openCategoryIds(db)]);
  const planned = planRules(rows, after, categories);
  const moved = new Set([...planned.set.flatMap(g => g.ids), ...planned.clear]);
  const counts = changes.map(() => 0);
  for (const t of rows) {
    if (!moved.has(t.id)) continue;
    const key = merchantKey(t.payee || t.description);
    // The change behind it: the rule that now decides it, else the rule that no longer does.
    for (const rule of [matchRule(after, key, t.amount_cents), matchRule(before, key, t.amount_cents)]) {
      const at = rule ? changes.findIndex(c => sameMatch(c.match, rule)) : -1;
      if (at >= 0) { counts[at]! += 1; break; }
    }
  }
  return counts;
}

export class RuleProposalStore {
  constructor(private readonly pool: DbPool) {}

  async read(input: { search?: string; offset?: number } = {}): Promise<RulesForAgent> {
    const [stored, rows, categories] = await Promise.all([
      readRulesText(this.pool),
      this.pool.query<{ payee: string; description: string; amount_cents: number; source: string | null; category: string | null }>(
        `SELECT t.payee, t.description, t.amount_cents, t.source, c.name AS category
         FROM budget_transactions t LEFT JOIN budget_categories c ON c.id = t.category_id
         WHERE NOT t.transfer ORDER BY t.txn_date DESC, t.id`),
      this.pool.query<{ name: string; kind: string }>('SELECT name, kind FROM budget_categories WHERE archived_at IS NULL ORDER BY sort_order, lower(name)'),
    ]);
    let rules: Rule[] = [];
    let problem: string | undefined;
    try {
      rules = parseRules(stored.yaml);
    } catch (err) {
      if (!(err instanceof RulesError)) throw err;
      problem = err.message;
    }
    const search = merchantKey(input.search ?? '');
    const found = new Map<string, MerchantForAgent & { cents: number; chosen: Set<string> }>();
    for (const t of rows.rows) {
      const key = merchantKey(t.payee || t.description);
      if (!key || (search && !key.includes(search)) || matchRule(rules, key, t.amount_cents)) continue;
      const direction = directionOf(t.amount_cents);
      const id = `${key}\u0000${direction}`;
      const m = found.get(id) ?? {
        payee: key, direction, transactions: 0, total: 0, example: (t.description || t.payee).slice(0, 120), ownerChose: null,
        generic: isGenericMerchant(key), cents: 0, chosen: new Set<string>(),
      };
      m.transactions += 1;
      m.cents += t.amount_cents;
      if (t.source === 'you' && t.category) m.chosen.add(t.category);
      found.set(id, m);
    }
    const all = [...found.values()].sort((a, b) => b.transactions - a.transactions || a.payee.localeCompare(b.payee));
    const offset = Number.isInteger(input.offset) && input.offset! > 0 ? input.offset! : 0;
    const page = all.slice(offset, offset + MERCHANT_PAGE).map(({ cents, chosen, ...m }) => ({
      ...m, total: cents / 100, ownerChose: chosen.size === 0 ? null : chosen.size === 1 ? [...chosen][0]! : 'mixed',
    }));
    return {
      currency: 'CAD', categories: categories.rows.map(c => ({ name: c.name, type: c.kind })), rules, ...(problem ? { problem } : {}),
      merchants: page, more: Math.max(0, all.length - offset - page.length),
    };
  }

  /** Records the changes for the owner to look at, replacing any still waiting in this chat. Changes no rule. */
  async propose(conversationId: string, input: unknown): Promise<RuleProposal> {
    if (!Array.isArray(input) || input.length === 0) throw new BudgetError('Give at least one rule');
    if (input.length > MAX_RULE_CHANGES) throw new BudgetError(`Propose at most ${MAX_RULE_CHANGES} rules at a time`);
    const wanted = input.map(readWanted);
    const source = (await readRulesText(this.pool)).yaml;
    const before = currentRules(source);
    const { rows } = await this.pool.query<{ name: string }>('SELECT name FROM budget_categories WHERE archived_at IS NULL');
    const names = new Map(rows.map(r => [r.name.toLowerCase(), r.name]));
    const changes: Omit<RuleChange, 'affects'>[] = [];
    for (const [i, w] of wanted.entries()) {
      if (wanted.findIndex(other => sameMatch(other.match, w.match)) !== i) throw new BudgetError(`${described(w.match)} appears twice. Give each rule once.`);
      const was = before.find(r => sameMatch(r, w.match))?.category ?? null;
      if (w.category === null) {
        if (was === null) throw new BudgetError(`There is no rule for ${described(w.match)} to remove`);
        changes.push({ action: 'remove', match: w.match, category: null, was });
        continue;
      }
      const category = names.get(w.category.toLowerCase());
      if (!category) throw new BudgetError(`There is no open category called "${w.category}"`);
      // The same as it is now: nothing to approve.
      if (was?.toLowerCase() === category.toLowerCase()) continue;
      changes.push({ action: was === null ? 'add' : 'change', match: w.match, category, was });
    }
    if (changes.length === 0) throw new BudgetError('The rules already say this: there is nothing to change');
    const after = parseRules(rewritten(source, changes));
    const affected = await countAffected(this.pool, before, after, changes);
    const proposed: RuleChange[] = changes.map((c, i) => ({ ...c, affects: affected[i]! }));

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE budget_rule_proposals SET status = 'replaced', decided_at = now() WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
      const made = await client.query<{ id: string; created_at: Date; expires_at: Date }>(
        'INSERT INTO budget_rule_proposals (conversation_id, changes) VALUES ($1, $2) RETURNING id, created_at, expires_at', [conversationId, JSON.stringify(proposed)]);
      await client.query('COMMIT');
      const r = made.rows[0]!;
      return { id: r.id, changes: proposed, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** The proposal waiting in this chat, if any. */
  async pending(conversationId: string): Promise<RuleProposal | null> {
    const { rows } = await this.pool.query<{ id: string; changes: RuleChange[]; created_at: Date; expires_at: Date }>(
      `SELECT id, changes, created_at, expires_at FROM budget_rule_proposals WHERE conversation_id = $1 AND status = 'pending' AND expires_at > now()`,
      [conversationId]);
    const r = rows[0];
    return r ? { id: r.id, changes: r.changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() } : null;
  }

  async discard(id: string, conversationId: string): Promise<void> {
    const done = await this.pool.query(
      `UPDATE budget_rule_proposals SET status = 'discarded', decided_at = now() WHERE id = $1 AND conversation_id = $2 AND status = 'pending'`, [id, conversationId]);
    if (!done.rowCount) throw new BudgetError('That proposal is no longer waiting', 'conflict');
  }

  /** The owner's approval: every change, or none. `changed` is how many transactions were re-categorised. */
  async apply(id: string, conversationId: string): Promise<{ rules: number; changed: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await lockRules(client);
      const found = await client.query<{ changes: RuleChange[] }>(
        `SELECT changes FROM budget_rule_proposals WHERE id = $1 AND conversation_id = $2 AND status = 'pending' AND expires_at > now() FOR UPDATE`, [id, conversationId]);
      const changes = found.rows[0]?.changes;
      if (!changes) throw new BudgetError('That proposal is no longer waiting', 'conflict');
      const source = (await readRulesText(client, true)).yaml;
      const rules = currentRules(source);
      const open = await openCategoryIds(client);
      for (const c of changes) {
        const now = rules.find(r => sameMatch(r, c.match))?.category ?? null;
        if (now?.toLowerCase() !== c.was?.toLowerCase() || (c.category !== null && !open.has(c.category.toLowerCase()))) {
          throw new BudgetError(`The rule for ${described(c.match)} or its category has changed since this was proposed, so nothing was applied. Ask for a new proposal.`, 'conflict');
        }
      }
      await writeRulesText(client, rewritten(source, changes));
      const changed = await applyRules(client);
      await client.query(`UPDATE budget_rule_proposals SET status = 'applied', decided_at = now() WHERE id = $1`, [id]);
      await client.query('COMMIT');
      return { rules: changes.length, changed };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
