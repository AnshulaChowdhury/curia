// comment-store.ts — comments on the budget's month grid (ADR-078). A comment sits on a category (a row heading), a
// month (a column heading), or one category's amount in one month.
//
// Owner-only data. The owner's console adds and deletes comments. The assistant can only propose them: applying a
// proposal is called by the signed-in owner's console alone. Comment text is stored as plain text with anything shaped
// like a secret removed (ADR-070), and is only ever rendered as text.

import type { DbPool } from '../db/connection.js';
import { redactSecrets } from '../security/redact-secrets.js';
import { isUuid } from '../util/uuid.js';
import { BudgetError } from './budget-store.js';

export const MAX_COMMENT_LENGTH = 500;
export const MAX_COMMENTS_PER_PLACE = 20;
export const MAX_COMMENTS = 2000;
export const MAX_PROPOSED_COMMENTS = 50;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export type CommentAuthor = 'owner' | 'assistant';

/** Where a comment sits: a category, a month, or both (one amount). Never neither. */
export interface CommentPlace { categoryId: string | null; month: string | null }

export interface BudgetComment extends CommentPlace {
  id: string;
  /** The category's name now; null for a comment on a month. */
  category: string | null;
  text: string;
  author: CommentAuthor;
  createdAt: string;
}

export interface ProposedComment extends CommentPlace { category: string | null; text: string }
export interface CommentProposal { id: string; changes: ProposedComment[]; createdAt: string; expiresAt: string }

/** All the assistant may do with comments it has not been told to leave alone: propose new ones. It cannot apply them. */
export interface BudgetCommenter {
  propose(conversationId: string, comments: unknown): Promise<CommentProposal>;
}

type Queryable = Pick<DbPool, 'query'>;

interface Row { id: string; category_id: string | null; category: string | null; month: string | null; body: string; author: CommentAuthor; created_at: Date }
const comment = (r: Row): BudgetComment => ({
  id: r.id, categoryId: r.category_id, category: r.category, month: r.month, text: r.body, author: r.author, createdAt: r.created_at.toISOString(),
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const samePlace = (a: CommentPlace, b: CommentPlace): boolean => a.categoryId === b.categoryId && a.month === b.month;

/** The text to store: line breaks kept, other control characters and secrets removed. Too long is refused, never cut. */
export function commentText(v: unknown): string {
  const typed = typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim() : '';
  if (!typed) throw new BudgetError('Write the comment');
  const text = redactSecrets(typed);
  // Counted as the database counts: by character, not by UTF-16 unit.
  if ([...text].length > MAX_COMMENT_LENGTH) throw new BudgetError(`Keep a comment to ${MAX_COMMENT_LENGTH} characters`);
  return text;
}

function monthOrNull(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !MONTH.test(v)) throw new BudgetError('month must be YYYY-MM');
  return v;
}

/** Open categories by id, locked for the rest of the transaction when asked, so one cannot be archived meanwhile. */
async function openCategoryNames(db: Queryable, lock = false): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM budget_categories WHERE archived_at IS NULL${lock ? ' FOR SHARE' : ''}`);
  return new Map(rows.map(r => [r.id, r.name]));
}

async function insert(db: Queryable, place: CommentPlace, text: string, author: CommentAuthor): Promise<{ id: string; created_at: Date }> {
  const counts = await db.query<{ here: number; total: number }>(
    `SELECT count(*) FILTER (WHERE category_id IS NOT DISTINCT FROM $1 AND month IS NOT DISTINCT FROM $2)::int AS here, count(*)::int AS total
     FROM budget_comments`, [place.categoryId, place.month]);
  if (counts.rows[0]!.here >= MAX_COMMENTS_PER_PLACE) throw new BudgetError(`There are already ${MAX_COMMENTS_PER_PLACE} comments there. Delete one first.`, 'conflict');
  if (counts.rows[0]!.total >= MAX_COMMENTS) throw new BudgetError(`The budget already has ${MAX_COMMENTS} comments. Delete some first.`, 'conflict');
  const made = await db.query<{ id: string; created_at: Date }>(
    'INSERT INTO budget_comments (category_id, month, body, author) VALUES ($1, $2, $3, $4) RETURNING id, created_at',
    [place.categoryId, place.month, text, author]);
  return made.rows[0]!;
}

export class CommentStore {
  constructor(private readonly pool: DbPool) {}

  /** Every comment on a month or an open category, oldest first. An archived category's comments are kept, not listed. */
  async list(): Promise<BudgetComment[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT n.id, n.category_id, c.name AS category, n.month, n.body, n.author, n.created_at
       FROM budget_comments n LEFT JOIN budget_categories c ON c.id = n.category_id
       WHERE c.archived_at IS NULL ORDER BY n.created_at, n.id`);
    return rows.map(comment);
  }

  /** The owner's own comment. */
  async add(input: { categoryId?: unknown; month?: unknown; text?: unknown }): Promise<BudgetComment> {
    const categoryId = input.categoryId === undefined || input.categoryId === null ? null : input.categoryId;
    if (categoryId !== null && !isUuid(categoryId)) throw new BudgetError('categoryId is not a category id');
    const place: CommentPlace = { categoryId: categoryId as string | null, month: monthOrNull(input.month) };
    if (place.categoryId === null && place.month === null) throw new BudgetError('Choose a category, a month, or both');
    const text = commentText(input.text);
    let category: string | null = null;
    if (place.categoryId !== null) {
      category = (await openCategoryNames(this.pool)).get(place.categoryId) ?? null;
      if (category === null) throw new BudgetError('No such open category', 'not_found');
    }
    const made = await insert(this.pool, place, text, 'owner');
    return { id: made.id, ...place, category, text, author: 'owner', createdAt: made.created_at.toISOString() };
  }

  async remove(id: string): Promise<void> {
    const done = await this.pool.query('DELETE FROM budget_comments WHERE id = $1', [id]);
    if (!done.rowCount) throw new BudgetError('No such comment', 'not_found');
  }

  /** Records the assistant's comments for the owner to look at, replacing any still waiting in this chat. Adds none. */
  async propose(conversationId: string, input: unknown): Promise<CommentProposal> {
    if (!Array.isArray(input) || input.length === 0) throw new BudgetError('Give at least one comment');
    if (input.length > MAX_PROPOSED_COMMENTS) throw new BudgetError(`Propose at most ${MAX_PROPOSED_COMMENTS} comments at a time`);
    const byName = new Map([...await openCategoryNames(this.pool)].map(([id, name]) => [name.toLowerCase(), { id, name }]));
    const existing = await this.list();
    const changes: ProposedComment[] = [];
    for (const raw of input as unknown[]) {
      if (!isObj(raw)) throw new BudgetError('Each comment must be an object');
      const asked = typeof raw['category'] === 'string' ? raw['category'].trim() : '';
      const found = asked ? byName.get(asked.toLowerCase()) : undefined;
      if (asked && !found) throw new BudgetError(`There is no open category called "${asked.slice(0, 60)}"`);
      const place = { categoryId: found?.id ?? null, month: monthOrNull(raw['month']) };
      if (place.categoryId === null && place.month === null) throw new BudgetError('Give each comment a category, a month, or both');
      const text = commentText(raw['text']);
      const said = (c: CommentPlace & { text: string }) => samePlace(c, place) && c.text === text;
      // Already there, or asked for twice: nothing more to approve.
      if (existing.some(said) || changes.some(said)) continue;
      changes.push({ ...place, category: found?.name ?? null, text });
    }
    if (changes.length === 0) throw new BudgetError('The budget already has these comments: there is nothing to add');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE budget_comment_proposals SET status = 'replaced', decided_at = now() WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
      const made = await client.query<{ id: string; created_at: Date; expires_at: Date }>(
        'INSERT INTO budget_comment_proposals (conversation_id, changes) VALUES ($1, $2) RETURNING id, created_at, expires_at', [conversationId, JSON.stringify(changes)]);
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
  async pending(conversationId: string): Promise<CommentProposal | null> {
    const { rows } = await this.pool.query<{ id: string; changes: ProposedComment[]; created_at: Date; expires_at: Date }>(
      `SELECT id, changes, created_at, expires_at FROM budget_comment_proposals WHERE conversation_id = $1 AND status = 'pending' AND expires_at > now()`,
      [conversationId]);
    const r = rows[0];
    return r ? { id: r.id, changes: r.changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() } : null;
  }

  async discard(id: string, conversationId: string): Promise<void> {
    const done = await this.pool.query(
      `UPDATE budget_comment_proposals SET status = 'discarded', decided_at = now() WHERE id = $1 AND conversation_id = $2 AND status = 'pending'`, [id, conversationId]);
    if (!done.rowCount) throw new BudgetError('That proposal is no longer waiting', 'conflict');
  }

  /** The owner's approval: every comment, or none. */
  async apply(id: string, conversationId: string): Promise<{ added: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query<{ changes: ProposedComment[] }>(
        `SELECT changes FROM budget_comment_proposals WHERE id = $1 AND conversation_id = $2 AND status = 'pending' AND expires_at > now() FOR UPDATE`, [id, conversationId]);
      const changes = found.rows[0]?.changes;
      if (!changes) throw new BudgetError('That proposal is no longer waiting', 'conflict');
      const open = await openCategoryNames(client, true);
      for (const c of changes) {
        // The card named the category: if it has been renamed or closed, the owner approved something else.
        if (c.categoryId !== null && open.get(c.categoryId) !== c.category) {
          throw new BudgetError(`"${c.category}" has changed since this was proposed, so nothing was added. Ask for a new proposal.`, 'conflict');
        }
        await insert(client, c, c.text, 'assistant');
      }
      await client.query(`UPDATE budget_comment_proposals SET status = 'applied', decided_at = now() WHERE id = $1`, [id]);
      await client.query('COMMIT');
      return { added: changes.length };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
