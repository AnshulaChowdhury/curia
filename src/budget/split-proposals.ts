// split-proposals.ts — splits of transactions across categories that the assistant proposes and the owner applies
// (ADR-095). A proposal names each transaction and its parts by category name and dollars; it is stored with what the card
// shows (the transaction as it was, and the parts in cents with their category ids), and applying it splits every
// transaction or none. Only the owner's console can apply one: the assistant's side has `propose` alone.
//
// Payee and account are bank text and notes are the assistant's text: stored and returned as plain strings, rendered as
// text only. Notes have anything shaped like a secret removed (ADR-070).

import type { DbPool } from '../db/connection.js';
import { redactSecrets } from '../security/redact-secrets.js';
import { isUuid } from '../util/uuid.js';
import { BudgetError, MAX_SPLIT_PARTS, archivedConflict, splitConflict, writeSplit } from './budget-store.js';
import { lockRules } from './rule-store.js';

/** The most transactions one proposal splits. */
export const MAX_PROPOSED_SPLITS = 20;
const MAX_NOTE = 200;

export interface ProposedPart { categoryId: string; category: string; amountCents: number; note: string }
export interface ProposedSplit {
  transactionId: string;
  /** The transaction as it was when proposed, for the card. */
  date: string; account: string; payee: string; amountCents: number;
  parts: ProposedPart[];
}
export interface SplitProposal { id: string; changes: ProposedSplit[]; createdAt: string; expiresAt: string }

/** All the assistant may do with splits: propose them. It cannot apply them. */
export interface BudgetSplitter {
  propose(conversationId: string, splits: unknown): Promise<SplitProposal>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Dollars as given, in whole cents: refused when not a finite amount with at most two decimals, or zero. */
function centsOf(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new BudgetError('Give each part an amount in dollars');
  const cents = Math.round(v * 100);
  if (Math.abs(v * 100 - cents) > 1e-6 || cents === 0 || Math.abs(cents) > 2_000_000_000) {
    throw new BudgetError('Give each part an amount in dollars and cents, not zero');
  }
  return cents;
}

/** A note to store: one line, no control characters or secrets. Too long is refused, never cut. */
function noteOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new BudgetError('A note is text');
  const note = redactSecrets(v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim());
  if ([...note].length > MAX_NOTE) throw new BudgetError(`Keep a note to ${MAX_NOTE} characters`);
  return note;
}

/** "-$12.34" for the messages a model reads. */
const money = (cents: number): string => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toFixed(2)}`;

export class SplitProposalStore {
  constructor(private readonly pool: DbPool) {}

  /** Records the assistant's splits for the owner to look at, replacing any still waiting in this chat. Splits nothing. */
  async propose(conversationId: string, input: unknown): Promise<SplitProposal> {
    if (!Array.isArray(input) || input.length === 0) throw new BudgetError('Give at least one transaction to split');
    if (input.length > MAX_PROPOSED_SPLITS) throw new BudgetError(`Propose at most ${MAX_PROPOSED_SPLITS} splits at a time`);
    const { rows: open } = await this.pool.query<{ id: string; name: string }>('SELECT id, name FROM budget_categories WHERE archived_at IS NULL');
    const byName = new Map(open.map(c => [c.name.toLowerCase(), c]));
    const changes: ProposedSplit[] = [];
    for (const raw of input as unknown[]) {
      if (!isObj(raw)) throw new BudgetError('Each split must be an object with transactionId and parts');
      const transactionId = raw['transactionId'];
      if (!isUuid(transactionId)) throw new BudgetError('Give each split the transaction id that budget-transactions or budget-needs-review returned');
      if (changes.some(c => c.transactionId === transactionId)) throw new BudgetError('Each transaction can be split once in a proposal');
      const found = await this.pool.query<{ date: string; account: string; payee: string; description: string; amount_cents: number; transfer: boolean }>(
        `SELECT to_char(txn_date, 'YYYY-MM-DD') AS date, account, payee, description, amount_cents, transfer FROM budget_transactions WHERE id = $1`, [transactionId]);
      const t = found.rows[0];
      if (!t) throw new BudgetError(`There is no transaction with id ${transactionId}`, 'not_found');
      const who = (t.payee || t.description).slice(0, 80);
      if (t.amount_cents === 0) throw new BudgetError(`${who} on ${t.date} is zero and cannot be split`);
      if (t.transfer) throw new BudgetError(`${who} on ${t.date} is labelled a transfer: the owner would have to take the label off before it can be split`);

      const asked = raw['parts'];
      if (!Array.isArray(asked) || asked.length < 2 || asked.length > MAX_SPLIT_PARTS) {
        throw new BudgetError(`A split needs between 2 and ${MAX_SPLIT_PARTS} parts`);
      }
      const given = asked.map((p: unknown) => {
        if (!isObj(p)) throw new BudgetError('Each part must be an object with category and amount');
        const name = typeof p['category'] === 'string' ? p['category'].trim() : '';
        const category = byName.get(name.toLowerCase());
        if (!category) throw new BudgetError(`There is no open category called "${name.slice(0, 60)}". Use a name budget-plan lists.`);
        return { category, cents: centsOf(p['amount']), note: noteOf(p['note']) };
      });
      // Every part in plain dollars, or every one with the transaction's sign: a mix would be a part of the other sign.
      const sign = Math.sign(t.amount_cents);
      if (!given.every(p => p.cents > 0) && !given.every(p => Math.sign(p.cents) === sign)) {
        throw new BudgetError('Every part goes the same way as the transaction: give each part as a positive amount');
      }
      const parts: ProposedPart[] = given.map(p => ({ categoryId: p.category.id, category: p.category.name, amountCents: sign * Math.abs(p.cents), note: p.note }));
      if (new Set(parts.map(p => p.categoryId)).size !== parts.length) throw new BudgetError(`Each category can appear only once in the split of ${who}`);
      const total = parts.reduce((n, p) => n + p.amountCents, 0);
      if (total !== t.amount_cents) {
        throw new BudgetError(`The parts for ${who} on ${t.date} add up to ${money(total)}, not its ${money(t.amount_cents)}. Make them add up exactly.`);
      }
      changes.push({ transactionId, date: t.date, account: t.account, payee: who, amountCents: t.amount_cents, parts });
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE budget_split_proposals SET status = 'replaced', decided_at = now() WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
      const made = await client.query<{ id: string; created_at: Date; expires_at: Date }>(
        'INSERT INTO budget_split_proposals (conversation_id, changes) VALUES ($1, $2) RETURNING id, created_at, expires_at', [conversationId, JSON.stringify(changes)]);
      await client.query('COMMIT');
      const r = made.rows[0]!;
      return { id: r.id, changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** The proposal waiting in this chat, if any. */
  async pending(conversationId: string): Promise<SplitProposal | null> {
    const { rows } = await this.pool.query<{ id: string; changes: ProposedSplit[]; created_at: Date; expires_at: Date }>(
      `SELECT id, changes, created_at, expires_at FROM budget_split_proposals WHERE conversation_id = $1 AND status = 'pending' AND expires_at > now()`,
      [conversationId]);
    const r = rows[0];
    return r ? { id: r.id, changes: r.changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() } : null;
  }

  async discard(id: string, conversationId: string): Promise<void> {
    const done = await this.pool.query(
      `UPDATE budget_split_proposals SET status = 'discarded', decided_at = now() WHERE id = $1 AND conversation_id = $2 AND status = 'pending'`, [id, conversationId]);
    if (!done.rowCount) throw new BudgetError('That proposal is no longer waiting', 'conflict');
  }

  /** The owner's approval: every transaction split as the card shows, or none. */
  async apply(id: string, conversationId: string): Promise<{ split: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // In the same order as the owner's own changes, so the two cannot wait on each other.
      await lockRules(client);
      const found = await client.query<{ changes: ProposedSplit[] }>(
        `SELECT changes FROM budget_split_proposals WHERE id = $1 AND conversation_id = $2 AND status = 'pending' AND expires_at > now() FOR UPDATE`, [id, conversationId]);
      const changes = found.rows[0]?.changes;
      if (!changes) throw new BudgetError('That proposal is no longer waiting', 'conflict');
      const { rows: open } = await client.query<{ id: string; name: string }>('SELECT id, name FROM budget_categories WHERE archived_at IS NULL FOR SHARE');
      const names = new Map(open.map(c => [c.id, c.name]));
      for (const c of changes) {
        // The card named the categories and the amount: if either has changed, the owner approved something else.
        const moved = c.parts.find(p => names.get(p.categoryId) !== p.category);
        if (moved) throw new BudgetError(`"${moved.category}" has changed since this was proposed, so nothing was split. Ask for a new proposal.`, 'conflict');
        const now = await client.query<{ amount_cents: number }>('SELECT amount_cents FROM budget_transactions WHERE id = $1', [c.transactionId]);
        if (now.rows[0]?.amount_cents !== c.amountCents) {
          throw new BudgetError(`${c.payee} on ${c.date} has changed since this was proposed, so nothing was split. Ask for a new proposal.`, 'conflict');
        }
        await writeSplit(client, c.transactionId, c.parts.map(p => ({ categoryId: p.categoryId, amountCents: p.amountCents, note: p.note })));
      }
      await client.query(`UPDATE budget_split_proposals SET status = 'applied', decided_at = now() WHERE id = $1`, [id]);
      await client.query('COMMIT');
      return { split: changes.length };
    } catch (err) {
      await client.query('ROLLBACK');
      throw splitConflict(archivedConflict(err));
    } finally {
      client.release();
    }
  }
}
