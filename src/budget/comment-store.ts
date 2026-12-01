// comment-store.ts — comments on the budget's month grid (ADR-078). A comment sits on a category (a row heading), a
// month (a column heading), or one category's amount in one month.
//
// Owner-only data. The owner's console adds and deletes comments. The assistant can only propose them: applying a
// proposal is called by the signed-in owner's console alone. A proposed comment may name a category that the budget
// proposal waiting in the same chat would create; it is held until that category exists (ADR-081). Comment text is stored as plain text with anything shaped
// like a secret removed (ADR-070), and is only ever rendered as text. Before applying, the owner may put a waiting
// comment on another open category (ADR-083).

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

/** A category name with no id is a category still waiting in this chat's budget proposal. */
export interface ProposedCategory { categoryId: string | null; category: string }
export interface ProposedComment extends CommentPlace {
  category: string | null; text: string;
  /** The category as proposed, kept while the owner has the comment on another one. */
  proposed?: ProposedCategory;
}
export interface CommentProposal {
  id: string; changes: ProposedComment[]; createdAt: string; expiresAt: string;
  /** Categories that do not exist yet, so nothing can be added until the budget changes are applied. */
  waitingFor?: string[];
}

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
const samePlace = (a: ProposedComment, b: ProposedComment): boolean =>
  a.categoryId === b.categoryId && a.month === b.month && a.category?.toLowerCase() === b.category?.toLowerCase();
/** The category a comment waits for, if its category was not there when it was proposed. */
const awaited = (c: { categoryId: string | null; category: string | null }): string | null => (c.categoryId === null ? c.category : null);
/** The same words in the same place, whether or not the category there exists yet. */
const sameComment = (a: ProposedComment, b: ProposedComment): boolean =>
  a.category?.toLowerCase() === b.category?.toLowerCase() && a.month === b.month && a.text === b.text;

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

/** The names the budget proposal waiting in this chat would create or rename a category to, by lower-cased name. */
async function proposedCategoryNames(db: Queryable, conversationId: string): Promise<Map<string, string>> {
  const { rows } = await db.query<{ changes: Array<{ action: string; name: string; renameFrom?: string }> }>(
    `SELECT changes FROM budget_proposals WHERE conversation_id = $1 AND status = 'pending' AND expires_at > now()`, [conversationId]);
  const coming = (rows[0]?.changes ?? []).filter(r => r.action === 'create' || (r.action === 'update' && r.renameFrom !== undefined));
  return new Map(coming.map(r => [r.name.toLowerCase(), r.name]));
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

/** Comments waiting in this chat for a category that will now not exist go on the one its amounts were put on (ADR-082). */
export async function moveAwaitedComments(db: Queryable, conversationId: string, from: string, to: { categoryId: string; category: string }): Promise<void> {
  const { rows } = await db.query<{ id: string; changes: ProposedComment[] }>(
    `SELECT id, changes FROM budget_comment_proposals WHERE conversation_id = $1 AND status = 'pending' FOR UPDATE`, [conversationId]);
  const waits = (c: { categoryId: string | null; category: string | null }) => awaited(c)?.toLowerCase() === from.toLowerCase();
  for (const waiting of rows) {
    if (!waiting.changes.some(c => waits(c) || (c.proposed && waits(c.proposed)))) continue;
    const moved = waiting.changes.map(c => {
      if (waits(c)) return { ...c, ...to };
      if (!c.proposed || !waits(c.proposed)) return c;
      // The owner had already put this one elsewhere: the way back now leads where the amounts went.
      const next: ProposedComment = { ...c, proposed: to };
      if (c.categoryId === to.categoryId) delete next.proposed;
      return next;
    });
    await db.query('UPDATE budget_comment_proposals SET changes = $2 WHERE id = $1', [waiting.id, JSON.stringify(moved)]);
  }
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
    const coming = await proposedCategoryNames(this.pool, conversationId);
    const existing = await this.list();
    const changes: ProposedComment[] = [];
    for (const raw of input as unknown[]) {
      if (!isObj(raw)) throw new BudgetError('Each comment must be an object');
      const asked = typeof raw['category'] === 'string' ? raw['category'].trim() : '';
      const found = asked ? byName.get(asked.toLowerCase()) : undefined;
      const later = asked && !found ? coming.get(asked.toLowerCase()) : undefined;
      if (asked && !found && later === undefined) {
        throw new BudgetError(`There is no open category called "${asked.slice(0, 60)}". For a new category, call budget-propose first, then propose its comments.`);
      }
      const place = { categoryId: found?.id ?? null, category: found?.name ?? later ?? null, month: monthOrNull(raw['month']) };
      if (place.category === null && place.month === null) throw new BudgetError('Give each comment a category, a month, or both');
      const proposed: ProposedComment = { ...place, text: commentText(raw['text']) };
      const said = (c: ProposedComment) => samePlace(c, proposed) && c.text === proposed.text;
      // Already there, or asked for twice: nothing more to approve.
      if (existing.some(said) || changes.some(said)) continue;
      changes.push(proposed);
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
    if (!r) return null;
    const proposal: CommentProposal = { id: r.id, changes: r.changes, createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString() };
    const wanted = [...new Set(r.changes.flatMap(c => awaited(c) ?? []))];
    if (wanted.length === 0) return proposal;
    const open = new Set([...(await openCategoryNames(this.pool)).values()].map(name => name.toLowerCase()));
    return { ...proposal, waitingFor: wanted.filter(name => !open.has(name.toLowerCase())) };
  }

  /** Every open category, by name, for the owner to choose from. */
  async categoryChoices(): Promise<Array<{ id: string; name: string }>> {
    return [...await openCategoryNames(this.pool)].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * The owner's choice of which category a waiting comment goes on: any open one, or null for the one proposed.
   * `index` is the comment's place in the proposal. Adds no comment.
   */
  async setCategory(id: string, conversationId: string, index: unknown, categoryId: unknown): Promise<CommentProposal> {
    if (!Number.isInteger(index) || !(categoryId === null || isUuid(categoryId))) throw new BudgetError('Name a comment, and a category id or null');
    const at = index as number;
    const existing = await this.list();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query<{ changes: ProposedComment[] }>(
        `SELECT changes FROM budget_comment_proposals WHERE id = $1 AND conversation_id = $2 AND status = 'pending' AND expires_at > now() FOR UPDATE`, [id, conversationId]);
      const changes = found.rows[0]?.changes;
      if (!changes) throw new BudgetError('That proposal is no longer waiting', 'conflict');
      const current = changes[at];
      if (!current || current.category === null) throw new BudgetError('That comment has no category to change');
      const { proposed: kept, ...rest } = current;
      const original: ProposedCategory = kept ?? { categoryId: current.categoryId, category: current.category };
      let next: ProposedComment;
      if (categoryId === null || categoryId === original.categoryId) {
        next = { ...rest, ...original };
      } else {
        const category = (await openCategoryNames(client)).get(categoryId as string);
        if (category === undefined) throw new BudgetError('No such open category', 'not_found');
        next = { ...rest, categoryId: categoryId as string, category, proposed: original };
      }
      if (existing.some(c => sameComment(c, next))) throw new BudgetError(`"${next.category}" already has this comment`, 'conflict');
      if (changes.some((c, i) => i !== at && sameComment(c, next))) throw new BudgetError(`"${next.category}" already gets this comment from this proposal`, 'conflict');
      await client.query('UPDATE budget_comment_proposals SET changes = $2 WHERE id = $1', [id, JSON.stringify(changes.map((c, i) => (i === at ? next : c)))]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    const now = await this.pending(conversationId);
    if (!now) throw new BudgetError('That proposal is no longer waiting', 'conflict');
    return now;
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
      const byName = new Map([...open].map(([categoryId, name]) => [name.toLowerCase(), categoryId]));
      for (const c of changes) {
        // The card named the category: if it has been renamed or closed, the owner approved something else.
        if (c.categoryId !== null && open.get(c.categoryId) !== c.category) {
          throw new BudgetError(`"${c.category}" has changed since this was proposed, so nothing was added. Ask for a new proposal.`, 'conflict');
        }
        const name = awaited(c);
        const categoryId = name === null ? c.categoryId : byName.get(name.toLowerCase());
        if (categoryId === undefined) {
          throw new BudgetError(`"${name}" does not exist yet, so nothing was added. Apply the budget changes first, then these comments.`, 'conflict');
        }
        await insert(client, { categoryId, month: c.month }, c.text, 'assistant');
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
