// vision-store.ts — each business's vision as numbered versions (ADR-085). The owner writes a draft, saves it as often
// as wanted, and adopts it: it becomes the current version, the one before it is kept as history, and an adopted
// version never changes. At most one draft and one current version exist per business.
//
// Saving and adopting carry the revision the editor last saw, so two editors cannot silently overwrite each other.

import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError, isUniqueViolation } from './venture-error.js';
import { refusePersonal } from './node-tx.js';
import { cleanVision, visionIsBlank, type VisionContent } from './vision-content.js';

export type VisionStatus = 'draft' | 'current' | 'superseded';

export interface VisionVersion {
  version: number;
  status: VisionStatus;
  content: VisionContent;
  revision: number;
  adoptedAt: string | null;
  updatedAt: string;
}

export interface VisionHistoryEntry { version: number; status: VisionStatus; adoptedAt: string | null }

export interface VisionView {
  current: VisionVersion | null;
  draft: VisionVersion | null;
  /** Every version, newest first, without its words. */
  history: VisionHistoryEntry[];
}

interface Row { version: number; status: VisionStatus; content: VisionContent; revision: number; adopted_at: Date | null; updated_at: Date }
const COLUMNS = 'version, status, content, revision, adopted_at, updated_at';
const version = (r: Row): VisionVersion => ({
  version: r.version, status: r.status, content: r.content, revision: r.revision,
  adoptedAt: r.adopted_at ? r.adopted_at.toISOString() : null, updatedAt: r.updated_at.toISOString(),
});

function expected(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new VentureError('expectedRevision must be a whole number from 1 up');
  return v;
}

type Queryable = Pick<DbPool, 'query'>;

export class VisionStore {
  constructor(private readonly pool: DbPool) {}

  async get(nodeId: string): Promise<VisionView> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    await this.requireNode(this.pool, nodeId);
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM venture_vision_versions WHERE node_id = $1 ORDER BY version DESC`, [nodeId]);
    const pick = (status: VisionStatus) => { const r = rows.find(x => x.status === status); return r ? version(r) : null; };
    return {
      current: pick('current'),
      draft: pick('draft'),
      history: rows.map(r => ({ version: r.version, status: r.status, adoptedAt: r.adopted_at ? r.adopted_at.toISOString() : null })),
    };
  }

  /** One version with its words, for reading history. */
  async getVersion(nodeId: string, number: number): Promise<VisionVersion> {
    if (!isUuid(nodeId) || !Number.isInteger(number) || number < 1) throw new VentureError('A business id and version number are required');
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM venture_vision_versions WHERE node_id = $1 AND version = $2`, [nodeId, number]);
    if (!rows[0]) throw new VentureError('No such version', 'not_found');
    return version(rows[0]);
  }

  /**
   * Save the draft: creates it when there is none. `expectedRevision` is the draft's revision the editor last saw, or
   * null when it saw none; a different one means somebody saved in between.
   */
  async saveDraft(nodeId: string, content: unknown, expectedRevision?: unknown): Promise<VisionVersion> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const clean = cleanVision(content);
    const seen = expected(expectedRevision);
    return this.inNode(nodeId, async client => {
      const draft = await client.query<{ revision: number }>(`SELECT revision FROM venture_vision_versions WHERE node_id = $1 AND status = 'draft' FOR UPDATE`, [nodeId]);
      if (draft.rows[0]) {
        if (seen !== draft.rows[0].revision) throw new VentureError('The draft changed since you opened it. Reload to see the latest.', 'conflict');
        const saved = await client.query<Row>(
          `UPDATE venture_vision_versions SET content = $2, revision = revision + 1, updated_at = now() WHERE node_id = $1 AND status = 'draft' RETURNING ${COLUMNS}`,
          [nodeId, JSON.stringify(clean)]);
        return version(saved.rows[0]!);
      }
      if (seen !== null) throw new VentureError('That draft is gone: it was adopted or discarded. Reload to see the latest.', 'conflict');
      const next = await client.query<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM venture_vision_versions WHERE node_id = $1', [nodeId]);
      const made = await client.query<Row>(
        `INSERT INTO venture_vision_versions (node_id, version, status, content) VALUES ($1, $2, 'draft', $3) RETURNING ${COLUMNS}`,
        [nodeId, next.rows[0]!.v, JSON.stringify(clean)]);
      return version(made.rows[0]!);
    });
  }

  async discardDraft(nodeId: string): Promise<void> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    await this.inNode(nodeId, async client => {
      const gone = await client.query(`DELETE FROM venture_vision_versions WHERE node_id = $1 AND status = 'draft'`, [nodeId]);
      if (gone.rowCount === 0) throw new VentureError('There is no draft to discard', 'not_found');
    }, false);
  }

  /** The draft becomes the current version, and the one before it becomes history. Adopted words never change. */
  async adopt(nodeId: string, expectedRevision?: unknown): Promise<VisionVersion> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const seen = expected(expectedRevision);
    return this.inNode(nodeId, async client => {
      const draft = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_vision_versions WHERE node_id = $1 AND status = 'draft' FOR UPDATE`, [nodeId]);
      const row = draft.rows[0];
      if (!row) throw new VentureError('There is no draft to adopt', 'not_found');
      if (seen !== row.revision) throw new VentureError('The draft changed since you opened it. Reload to see the latest.', 'conflict');
      if (visionIsBlank(row.content)) throw new VentureError('Write something in the draft before adopting it');
      await client.query(`UPDATE venture_vision_versions SET status = 'superseded', updated_at = now() WHERE node_id = $1 AND status = 'current'`, [nodeId]);
      const adopted = await client.query<Row>(
        `UPDATE venture_vision_versions SET status = 'current', adopted_at = now(), updated_at = now() WHERE node_id = $1 AND status = 'draft' RETURNING ${COLUMNS}`, [nodeId]);
      return version(adopted.rows[0]!);
    });
  }

  private async requireNode(db: Queryable, nodeId: string): Promise<{ archived: boolean }> {
    const { rows } = await db.query<{ archived_at: Date | null }>('SELECT archived_at FROM venture_nodes WHERE id = $1', [nodeId]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    return { archived: rows[0].archived_at !== null };
  }

  /** Run a change to one business's vision in a transaction that holds that business's row, so changes queue up. */
  private async inNode<T>(nodeId: string, work: (client: Queryable) => Promise<T>, writes = true): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const node = await client.query<{ archived_at: Date | null; kind: string }>('SELECT archived_at, kind FROM venture_nodes WHERE id = $1 FOR UPDATE', [nodeId]);
      if (!node.rows[0]) throw new VentureError('No such business', 'not_found');
      if (node.rows[0].archived_at) throw new VentureError('Restore the business before changing its vision', 'conflict');
      // A personal project keeps no vision (ADR-098); throwing a draft away is still allowed.
      if (writes) refusePersonal(node.rows[0].kind, 'vision');
      const done = await work(client);
      await client.query('COMMIT');
      return done;
    } catch (err) {
      await client.query('ROLLBACK');
      if (isUniqueViolation(err)) throw new VentureError('The vision changed while you were saving. Reload and try again.', 'conflict');
      throw err;
    } finally {
      client.release();
    }
  }
}
