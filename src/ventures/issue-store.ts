// issue-store.ts — a business's issues list (ADR-088): problems and chances to work through in three steps, identify (what it
// is and what is behind it), discuss (what was said) and solve (what was decided). Short-term issues are for the weeks ahead;
// long-term ones are kept until their time. The list is ranked, lowest first, among the open issues of each kind.
//
// An issue is solved or dropped, never deleted, and can be reopened. One that is bigger than its business can be escalated
// to the business above it. To-dos made from an issue are manual-only tasks (ADR-086) that point back at it; they are made
// through the traction store. The owner's console is the only caller; no agent reaches this.

import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError } from './venture-error.js';
import { inLiveNode } from './node-tx.js';
import { words } from './vision-content.js';
import type { Person, PlanTask } from './traction-store.js';

export const MAX_OPEN_ISSUES = 200;
export const FINISHED_LOOKBACK_DAYS = 90;
export const HORIZONS = ['short_term', 'long_term'] as const;
export type Horizon = (typeof HORIZONS)[number];
export const ISSUE_STATUSES = ['open', 'solved', 'dropped'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export const ISSUE_SOURCES = ['manual', 'scorecard', 'rock', 'meeting', 'import'] as const;
export type IssueSource = (typeof ISSUE_SOURCES)[number];

export interface Issue {
  id: string; nodeId: string; horizon: Horizon; title: string; detail: string; rootCause: string; discussion: string; solution: string;
  rank: number; status: IssueStatus; raisedBy: Person; source: IssueSource; sourceRef: string | null; solvedAt: string | null; createdAt: string;
  /** To-dos made from this issue that are not finished or put away. */
  todos: PlanTask[];
}

export interface IssueInput {
  title?: unknown; horizon?: unknown; detail?: unknown; rootCause?: unknown; discussion?: unknown; solution?: unknown; status?: unknown; raisedBy?: unknown;
}

interface Row {
  id: string; node_id: string; horizon: Horizon; title: string; detail: string; root_cause: string; discussion: string; solution: string;
  rank: number; status: IssueStatus; raised_by: Person; source: IssueSource; source_ref: string | null; solved_at: Date | null; created_at: Date;
}
interface TodoRow {
  task_id: string; node_id: string; issue_id: string; title: string; description: string | null; owner: string; status: string; due_at: Date | null;
  created_at: Date; updated_at: Date;
}

const COLUMNS = 'id, node_id, horizon, title, detail, root_cause, discussion, solution, rank, status, raised_by, source, source_ref, solved_at, created_at';

const issue = (r: Row, todos: PlanTask[]): Issue => ({
  id: r.id, nodeId: r.node_id, horizon: r.horizon, title: r.title, detail: r.detail, rootCause: r.root_cause, discussion: r.discussion, solution: r.solution,
  rank: r.rank, status: r.status, raisedBy: r.raised_by, source: r.source, sourceRef: r.source_ref,
  solvedAt: r.solved_at ? r.solved_at.toISOString() : null, createdAt: r.created_at.toISOString(), todos,
});
const todo = (r: TodoRow): PlanTask => ({
  taskId: r.task_id, nodeId: r.node_id, kind: 'todo', rockId: null, goalId: null, issueId: r.issue_id, title: r.title, description: r.description ?? '',
  owner: r.owner === 'curia' ? 'curia' : 'owner', status: r.status, dueOn: r.due_at ? r.due_at.toISOString().slice(0, 10) : null,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

function title(v: unknown): string {
  const text = words(v, 'The title', 200).replace(/\s+/g, ' ').trim();
  if (text === '') throw new VentureError('Give the issue a title');
  return text;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new VentureError(`${what} must be one of ${allowed.join(', ')}`);
  return v as T;
}

type Queryable = Pick<DbPool, 'query'>;

export class IssueStore {
  constructor(private readonly pool: DbPool) {}

  /** The business's open issues, short-term first in rank order, and those solved or dropped in the last three months. */
  async list(nodeId: string): Promise<Issue[]> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const node = await this.pool.query('SELECT 1 FROM venture_nodes WHERE id = $1', [nodeId]);
    if (node.rowCount === 0) throw new VentureError('No such business', 'not_found');
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM venture_issues
       WHERE node_id = $1 AND (status = 'open' OR updated_at > now() - make_interval(days => $2))
       ORDER BY (status <> 'open'), horizon DESC, rank, created_at, id`, [nodeId, FINISHED_LOOKBACK_DAYS]);
    return this.withTodos(this.pool, rows);
  }

  async create(nodeId: string, input: IssueInput): Promise<Issue> {
    return this.createFrom(nodeId, input, { source: 'manual', sourceRef: null });
  }

  /** Raise an issue that something else noticed (the scorecard, a rock, a meeting). Only one open issue per source and reference. */
  async createFrom(nodeId: string, input: IssueInput, origin: { source: IssueSource; sourceRef: string | null }): Promise<Issue> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const values = {
      title: title(input.title), horizon: oneOf(input.horizon === undefined ? 'short_term' : input.horizon, HORIZONS, 'horizon'),
      detail: words(input.detail, 'The detail', 2000), raisedBy: oneOf(input.raisedBy === undefined ? 'owner' : input.raisedBy, ['owner', 'curia'] as const, 'raisedBy'),
    };
    return inLiveNode(this.pool, nodeId, async (client) => {
      const open = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM venture_issues WHERE node_id = $1 AND status = 'open'`, [nodeId]);
      if (open.rows[0]!.n >= MAX_OPEN_ISSUES) throw new VentureError(`There are already ${MAX_OPEN_ISSUES} open issues`, 'conflict');
      if (origin.sourceRef !== null) {
        const same = await client.query(`SELECT 1 FROM venture_issues WHERE node_id = $1 AND source = $2 AND source_ref = $3 AND status = 'open'`, [nodeId, origin.source, origin.sourceRef]);
        if (same.rows.length > 0) throw new VentureError('An issue about that is already open', 'conflict');
      }
      const rank = await this.nextRank(client, nodeId, values.horizon);
      const made = await client.query<Row>(
        `INSERT INTO venture_issues (node_id, horizon, title, detail, raised_by, rank, source, source_ref) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
        [nodeId, values.horizon, values.title, values.detail, values.raisedBy, rank, origin.source, origin.sourceRef]);
      return issue(made.rows[0]!, []);
    });
  }

  /** Change any of the issue's words, its kind or its status. A horizon change puts it last in its new list; reopening does too. */
  async update(issueId: string, patch: IssueInput): Promise<Issue> {
    if (!isUuid(issueId)) throw new VentureError('An issue id is required');
    const nodeId = await this.nodeOf(issueId);
    return inLiveNode(this.pool, nodeId, async (client) => {
      const current = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_issues WHERE id = $1 FOR UPDATE`, [issueId]);
      const row = current.rows[0];
      if (!row) throw new VentureError('No such issue', 'not_found');
      const sets: string[] = [];
      const values: unknown[] = [issueId];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (patch.title !== undefined) set('title', title(patch.title));
      if (patch.detail !== undefined) set('detail', words(patch.detail, 'The detail', 2000));
      if (patch.rootCause !== undefined) set('root_cause', words(patch.rootCause, 'The root cause', 1000));
      if (patch.discussion !== undefined) set('discussion', words(patch.discussion, 'The discussion', 2000));
      if (patch.solution !== undefined) set('solution', words(patch.solution, 'The solution', 1000));
      if (patch.raisedBy !== undefined) set('raised_by', oneOf(patch.raisedBy, ['owner', 'curia'] as const, 'raisedBy'));
      const horizon = patch.horizon === undefined ? row.horizon : oneOf(patch.horizon, HORIZONS, 'horizon');
      const status = patch.status === undefined ? row.status : oneOf(patch.status, ISSUE_STATUSES, 'status');
      const reopening = status === 'open' && row.status !== 'open';
      // A horizon change on an open issue, or reopening one, puts it last in the list it joins.
      const needsNewRank = reopening || (row.status === 'open' && status === 'open' && horizon !== row.horizon);
      if (horizon !== row.horizon) set('horizon', horizon);
      if (status !== row.status) {
        set('status', status);
        sets.push(status === 'solved' ? 'solved_at = now()' : 'solved_at = NULL');
      }
      if (reopening) {
        const open = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM venture_issues WHERE node_id = $1 AND status = 'open'`, [row.node_id]);
        if (open.rows[0]!.n >= MAX_OPEN_ISSUES) throw new VentureError(`There are already ${MAX_OPEN_ISSUES} open issues`, 'conflict');
      }
      if (needsNewRank) set('rank', await this.nextRank(client, row.node_id, horizon));
      if (sets.length > 0) await client.query(`UPDATE venture_issues SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      const after = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_issues WHERE id = $1`, [issueId]);
      return (await this.withTodos(client, after.rows))[0]!;
    });
  }

  /** Move an open issue up or down among the open issues of its kind. At either end it stays where it is. */
  async move(issueId: string, direction: unknown): Promise<Issue[]> {
    if (!isUuid(issueId)) throw new VentureError('An issue id is required');
    const way = oneOf(direction, ['up', 'down'] as const, 'direction');
    const nodeId = await this.nodeOf(issueId);
    return inLiveNode(this.pool, nodeId, async (client) => {
      const here = await client.query<{ id: string; horizon: Horizon; rank: number; status: IssueStatus }>(
        'SELECT id, horizon, rank, status FROM venture_issues WHERE id = $1 FOR UPDATE', [issueId]);
      const row = here.rows[0];
      if (!row) throw new VentureError('No such issue', 'not_found');
      if (row.status !== 'open') throw new VentureError('Only an open issue can be moved', 'conflict');
      const neighbour = await client.query<{ id: string; rank: number }>(
        `SELECT id, rank FROM venture_issues WHERE node_id = $1 AND horizon = $2 AND status = 'open' AND ${way === 'up' ? 'rank < $3' : 'rank > $3'}
         ORDER BY rank ${way === 'up' ? 'DESC' : 'ASC'}, id LIMIT 1 FOR UPDATE`, [nodeId, row.horizon, row.rank]);
      const other = neighbour.rows[0];
      if (other) {
        await client.query('UPDATE venture_issues SET rank = $2, updated_at = now() WHERE id = $1', [row.id, other.rank]);
        await client.query('UPDATE venture_issues SET rank = $2, updated_at = now() WHERE id = $1', [other.id, row.rank]);
      }
      const all = await client.query<Row>(
        `SELECT ${COLUMNS} FROM venture_issues WHERE node_id = $1 AND status = 'open' ORDER BY horizon DESC, rank, created_at, id`, [nodeId]);
      return this.withTodos(client, all.rows);
    });
  }

  /**
   * Hand an open issue up to the business above this one, last in the same kind of list there. Its to-dos stay with this
   * business, no longer tied to the issue. A business with no live parent has nowhere to send it.
   */
  async escalate(issueId: string): Promise<Issue> {
    if (!isUuid(issueId)) throw new VentureError('An issue id is required');
    const nodeId = await this.nodeOf(issueId);
    const parent = await this.pool.query<{ parent_id: string | null; parent_archived: Date | null; archived_at: Date | null }>(
      `SELECT n.parent_id, n.archived_at, p.archived_at AS parent_archived FROM venture_nodes n LEFT JOIN venture_nodes p ON p.id = n.parent_id WHERE n.id = $1`, [nodeId]);
    if (parent.rows[0]?.archived_at) throw new VentureError('Restore the business before changing its plan', 'conflict');
    const above = parent.rows[0]?.parent_id ?? null;
    if (above === null) throw new VentureError('There is no business above this one to hand it to', 'conflict');
    if (parent.rows[0]!.parent_archived) throw new VentureError('The business above is archived', 'conflict');
    // The business above is locked too, so a rank in its list is taken once; both rows are locked in a fixed order.
    return inLiveNode(this.pool, above, async (client) => {
      const here = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_issues WHERE id = $1 FOR UPDATE`, [issueId]);
      const row = here.rows[0];
      if (!row || row.node_id !== nodeId) throw new VentureError('No such issue', 'not_found');
      if (row.status !== 'open') throw new VentureError('Only an open issue can be escalated', 'conflict');
      const open = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM venture_issues WHERE node_id = $1 AND status = 'open'`, [above]);
      if (open.rows[0]!.n >= MAX_OPEN_ISSUES) throw new VentureError(`The business above already has ${MAX_OPEN_ISSUES} open issues`, 'conflict');
      await client.query('UPDATE venture_task_links SET issue_id = NULL WHERE issue_id = $1', [issueId]);
      const rank = await this.nextRank(client, above, row.horizon);
      const moved = await client.query<Row>(
        `UPDATE venture_issues SET node_id = $2, rank = $3, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, [issueId, above, rank]);
      return issue(moved.rows[0]!, []);
    });
  }

  private async nodeOf(issueId: string): Promise<string> {
    const { rows } = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_issues WHERE id = $1', [issueId]);
    if (!rows[0]) throw new VentureError('No such issue', 'not_found');
    return rows[0].node_id;
  }

  private async nextRank(db: Queryable, nodeId: string, horizon: Horizon): Promise<number> {
    const { rows } = await db.query<{ r: number }>(
      `SELECT coalesce(max(rank) + 1, 0)::int AS r FROM venture_issues WHERE node_id = $1 AND horizon = $2 AND status = 'open'`, [nodeId, horizon]);
    return rows[0]!.r;
  }

  /** Attach to each issue the to-dos made from it that are still open. */
  private async withTodos(db: Queryable, rows: Row[]): Promise<Issue[]> {
    if (rows.length === 0) return [];
    const todos = await db.query<TodoRow>(
      `SELECT l.task_id, l.node_id, l.issue_id, t.title, t.description, t.owner, t.status, t.due_at, t.created_at, t.updated_at
       FROM venture_task_links l JOIN tasks t ON t.id = l.task_id
       WHERE l.issue_id = ANY($1::uuid[]) AND t.status NOT IN ('done', 'cancelled')
       ORDER BY t.due_at NULLS LAST, t.created_at, l.task_id`, [rows.map(r => r.id)]);
    return rows.map(r => issue(r, todos.rows.filter(t => t.issue_id === r.id).map(todo)));
  }
}
