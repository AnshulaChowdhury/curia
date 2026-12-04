// node-store.ts — the businesses the owner runs (ADR-085). They nest: a company holds groups and businesses, a group
// holds businesses. A business has no end date, so a node is archived, never finished or deleted.
//
// Owner-only data. Every change that moves a node, or adds one under another, takes one advisory lock first, so two
// requests cannot together make a loop or a tree deeper than MAX_DEPTH.

import { DateTime } from 'luxon';
import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError, isUniqueViolation } from './venture-error.js';

export const MAX_DEPTH = 4;
export const MAX_NODES = 200;
export const MAX_NAME_LENGTH = 120;
export const NODE_KINDS = ['company', 'group', 'business', 'personal'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

const NAME_INDEX = 'venture_nodes_name_idx';
/** One number for every tree-shaping change; held until the transaction ends. */
const TREE_LOCK = 'venture_nodes_tree';

export interface VentureNode {
  id: string;
  parentId: string | null;
  name: string;
  kind: NodeKind;
  /** An IANA zone name, or null for the instance's own timezone. */
  timezone: string | null;
  fiscalYearStartMonth: number;
  position: number;
  archivedAt: string | null;
  /** The adopted vision's number, or null when none has been adopted. */
  visionVersion: number | null;
  hasDraft: boolean;
}

export interface NewNode {
  parentId?: unknown; name?: unknown; kind?: unknown; timezone?: unknown; fiscalYearStartMonth?: unknown;
}
export interface NodePatch extends NewNode { position?: unknown }

interface Row {
  id: string; parent_id: string | null; name: string; kind: NodeKind; timezone: string | null; fiscal_year_start_month: number;
  position: number; archived_at: Date | null; vision_version: number | null; has_draft: boolean;
}

const SELECT = `
  SELECT n.id, n.parent_id, n.name, n.kind, n.timezone, n.fiscal_year_start_month, n.position, n.archived_at,
         (SELECT v.version FROM venture_vision_versions v WHERE v.node_id = n.id AND v.status = 'current') AS vision_version,
         EXISTS (SELECT 1 FROM venture_vision_versions v WHERE v.node_id = n.id AND v.status = 'draft') AS has_draft
  FROM venture_nodes n`;

const node = (r: Row): VentureNode => ({
  id: r.id, parentId: r.parent_id, name: r.name, kind: r.kind, timezone: r.timezone, fiscalYearStartMonth: r.fiscal_year_start_month,
  position: r.position, archivedAt: r.archived_at ? r.archived_at.toISOString() : null, visionVersion: r.vision_version, hasDraft: r.has_draft,
});

type Queryable = Pick<DbPool, 'query'>;

function cleanName(v: unknown): string {
  const name = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (name === '') throw new VentureError('Give the business a name');
  if ([...name].length > MAX_NAME_LENGTH) throw new VentureError(`Keep a name to ${MAX_NAME_LENGTH} characters`);
  return name;
}

/**
 * A personal project (ADR-098) stands on its own: no parent, nothing under it. And a business can become one only while
 * it keeps nothing a personal project does not (a vision, goals, rocks, meetings), so nothing is hidden by the change.
 */
async function checkPersonal(client: Pick<DbPool, 'query'>, id: string | null, kind: NodeKind, parentId: string | null): Promise<void> {
  if (parentId !== null) {
    const parent = await client.query<{ kind: NodeKind }>('SELECT kind FROM venture_nodes WHERE id = $1', [parentId]);
    if (parent.rows[0]?.kind === 'personal') throw new VentureError('A personal project cannot hold other projects', 'conflict');
  }
  if (kind !== 'personal') return;
  if (parentId !== null) throw new VentureError('A personal project stands on its own: it cannot go under a business', 'conflict');
  if (id === null) return;
  const kept = await client.query<{ part: string }>(
    `SELECT 'projects under it' AS part WHERE EXISTS (SELECT 1 FROM venture_nodes WHERE parent_id = $1)
     UNION ALL SELECT 'a vision' WHERE EXISTS (SELECT 1 FROM venture_vision_versions WHERE node_id = $1)
     UNION ALL SELECT 'goals' WHERE EXISTS (SELECT 1 FROM venture_goals WHERE node_id = $1)
     UNION ALL SELECT 'rocks' WHERE EXISTS (SELECT 1 FROM venture_rocks WHERE node_id = $1)
     UNION ALL SELECT 'meetings' WHERE EXISTS (SELECT 1 FROM venture_meetings WHERE node_id = $1)`, [id]);
  if (kept.rows.length > 0) {
    throw new VentureError(`It has ${kept.rows.map(r => r.part).join(', ')}, which a personal project does not keep. Make a new personal project instead.`, 'conflict');
  }
}

function cleanKind(v: unknown): NodeKind {
  if (typeof v !== 'string' || !(NODE_KINDS as readonly string[]).includes(v)) throw new VentureError(`kind must be one of ${NODE_KINDS.join(', ')}`);
  return v as NodeKind;
}

function cleanZone(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 64 || !DateTime.local().setZone(v).isValid) throw new VentureError('timezone must be a zone name such as America/Toronto');
  return v;
}

function cleanMonth(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 12) throw new VentureError('The fiscal year starts in a month from 1 to 12');
  return v;
}

const cleanParent = (v: unknown): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (!isUuid(v)) throw new VentureError('parentId is not a business id');
  return v;
};

/** How many levels there are from the top down to this node, counting it (a top-level node is 1). */
async function depthOf(db: Queryable, id: string): Promise<number> {
  const { rows } = await db.query<{ depth: number }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, 1 AS depth FROM venture_nodes WHERE id = $1
       UNION ALL
       SELECT n.id, n.parent_id, up.depth + 1 FROM venture_nodes n JOIN up ON n.id = up.parent_id
     ) SELECT max(depth)::int AS depth FROM up`, [id]);
  return rows[0]?.depth ?? 0;
}

/** The node and everything under it, with each one's depth below it (the node itself is 1). */
async function subtree(db: Queryable, id: string): Promise<Array<{ id: string; depth: number }>> {
  const { rows } = await db.query<{ id: string; depth: number }>(
    `WITH RECURSIVE down AS (
       SELECT id, 1 AS depth FROM venture_nodes WHERE id = $1
       UNION ALL
       SELECT n.id, down.depth + 1 FROM venture_nodes n JOIN down ON n.parent_id = down.id
     ) SELECT id, depth FROM down`, [id]);
  return rows;
}

export class NodeStore {
  constructor(private readonly pool: DbPool) {}

  /** Every business, top-down by position then name. Archived ones only when asked. */
  async list(includeArchived = false): Promise<VentureNode[]> {
    const { rows } = await this.pool.query<Row>(`${SELECT} ${includeArchived ? '' : 'WHERE n.archived_at IS NULL'} ORDER BY n.position, lower(n.name), n.id`);
    return rows.map(node);
  }

  async get(id: string): Promise<VentureNode> {
    if (!isUuid(id)) throw new VentureError('A business id is required');
    const { rows } = await this.pool.query<Row>(`${SELECT} WHERE n.id = $1`, [id]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    return node(rows[0]);
  }

  async create(input: NewNode): Promise<VentureNode> {
    const parentId = cleanParent(input.parentId);
    const name = cleanName(input.name);
    const kind = input.kind === undefined ? 'business' : cleanKind(input.kind);
    const timezone = cleanZone(input.timezone);
    const month = input.fiscalYearStartMonth === undefined ? 1 : cleanMonth(input.fiscalYearStartMonth);
    return this.inTree(async client => {
      const count = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM venture_nodes');
      if (count.rows[0]!.n >= MAX_NODES) throw new VentureError(`There are already ${MAX_NODES} businesses`, 'conflict');
      if (parentId !== null) {
        const parent = await client.query<{ archived_at: Date | null }>('SELECT archived_at FROM venture_nodes WHERE id = $1', [parentId]);
        if (!parent.rows[0]) throw new VentureError('No such parent business', 'not_found');
        if (parent.rows[0].archived_at) throw new VentureError('Restore the parent business first', 'conflict');
        if (await depthOf(client, parentId) + 1 > MAX_DEPTH) throw new VentureError(`Businesses can nest ${MAX_DEPTH} levels deep`, 'conflict');
      }
      await checkPersonal(client, null, kind, parentId);
      const next = await client.query<{ p: number }>(
        'SELECT coalesce(max(position) + 1, 0)::int AS p FROM venture_nodes WHERE parent_id IS NOT DISTINCT FROM $1', [parentId]);
      const made = await client.query<{ id: string }>(
        `INSERT INTO venture_nodes (parent_id, name, kind, timezone, fiscal_year_start_month, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [parentId, name, kind, timezone, month, next.rows[0]!.p]);
      return this.getWith(client, made.rows[0]!.id);
    });
  }

  /** Change any of name, kind, timezone, fiscal year, position or parent. Moving checks for loops and depth. */
  async update(id: string, patch: NodePatch): Promise<VentureNode> {
    if (!isUuid(id)) throw new VentureError('A business id is required');
    return this.inTree(async client => {
      const found = await client.query<Row>(`${SELECT} WHERE n.id = $1 FOR UPDATE OF n`, [id]);
      const current = found.rows[0];
      if (!current) throw new VentureError('No such business', 'not_found');
      const sets: string[] = [];
      const values: unknown[] = [id];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (patch.name !== undefined) set('name', cleanName(patch.name));
      if (patch.kind !== undefined) set('kind', cleanKind(patch.kind));
      if (patch.timezone !== undefined) set('timezone', cleanZone(patch.timezone));
      if (patch.fiscalYearStartMonth !== undefined) set('fiscal_year_start_month', cleanMonth(patch.fiscalYearStartMonth));
      if (patch.position !== undefined) {
        if (typeof patch.position !== 'number' || !Number.isInteger(patch.position) || patch.position < 0 || patch.position > 10_000) throw new VentureError('position must be a whole number from 0 up');
        set('position', patch.position);
      }
      if (patch.parentId !== undefined) {
        const parentId = cleanParent(patch.parentId);
        if (parentId !== current.parent_id) {
          if (parentId !== null) {
            const parent = await client.query<{ archived_at: Date | null }>('SELECT archived_at FROM venture_nodes WHERE id = $1', [parentId]);
            if (!parent.rows[0]) throw new VentureError('No such parent business', 'not_found');
            if (parent.rows[0].archived_at) throw new VentureError('Restore the parent business first', 'conflict');
            const below = await subtree(client, id);
            if (below.some(n => n.id === parentId)) throw new VentureError('A business cannot go under itself or one of its own', 'conflict');
            const height = Math.max(...below.map(n => n.depth));
            if (await depthOf(client, parentId) + height > MAX_DEPTH) throw new VentureError(`Businesses can nest ${MAX_DEPTH} levels deep`, 'conflict');
          }
          const next = await client.query<{ p: number }>(
            'SELECT coalesce(max(position) + 1, 0)::int AS p FROM venture_nodes WHERE parent_id IS NOT DISTINCT FROM $1', [parentId]);
          set('parent_id', parentId);
          if (patch.position === undefined) set('position', next.rows[0]!.p);
        }
      }
      const kind = patch.kind !== undefined ? cleanKind(patch.kind) : current.kind;
      const parentId = patch.parentId !== undefined ? cleanParent(patch.parentId) : current.parent_id;
      if (kind !== current.kind || parentId !== current.parent_id) await checkPersonal(client, id, kind, parentId);
      if (sets.length > 0) await client.query(`UPDATE venture_nodes SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      return this.getWith(client, id);
    });
  }

  /** Put a business away. It must have no live businesses under it. Its records are kept. */
  async archive(id: string): Promise<VentureNode> {
    if (!isUuid(id)) throw new VentureError('A business id is required');
    return this.inTree(async client => {
      const found = await client.query<{ archived_at: Date | null }>('SELECT archived_at FROM venture_nodes WHERE id = $1 FOR UPDATE', [id]);
      if (!found.rows[0]) throw new VentureError('No such business', 'not_found');
      if (found.rows[0].archived_at === null) {
        const kids = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM venture_nodes WHERE parent_id = $1 AND archived_at IS NULL', [id]);
        if (kids.rows[0]!.n > 0) throw new VentureError('Archive the businesses under it first', 'conflict');
        await client.query('UPDATE venture_nodes SET archived_at = now(), updated_at = now() WHERE id = $1', [id]);
      }
      return this.getWith(client, id);
    });
  }

  async restore(id: string): Promise<VentureNode> {
    if (!isUuid(id)) throw new VentureError('A business id is required');
    return this.inTree(async client => {
      const found = await client.query<{ parent_id: string | null; archived_at: Date | null }>('SELECT parent_id, archived_at FROM venture_nodes WHERE id = $1 FOR UPDATE', [id]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such business', 'not_found');
      if (row.archived_at !== null) {
        if (row.parent_id !== null) {
          const parent = await client.query<{ archived_at: Date | null }>('SELECT archived_at FROM venture_nodes WHERE id = $1', [row.parent_id]);
          if (parent.rows[0]?.archived_at) throw new VentureError('Restore the parent business first', 'conflict');
        }
        await client.query('UPDATE venture_nodes SET archived_at = NULL, updated_at = now() WHERE id = $1', [id]);
      }
      return this.getWith(client, id);
    });
  }

  private async getWith(db: Queryable, id: string): Promise<VentureNode> {
    const { rows } = await db.query<Row>(`${SELECT} WHERE n.id = $1`, [id]);
    return node(rows[0]!);
  }

  /** Run a tree-shaping change in one transaction under the tree lock; a name already taken becomes a conflict. */
  private async inTree<T>(work: (client: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [TREE_LOCK]);
      const done = await work(client);
      await client.query('COMMIT');
      return done;
    } catch (err) {
      await client.query('ROLLBACK');
      if (isUniqueViolation(err, NAME_INDEX)) throw new VentureError('A business with that name is already there', 'conflict');
      throw err;
    } finally {
      client.release();
    }
  }
}
