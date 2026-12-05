// pro-forma-store.ts — a business's pro forma (ADR-099): its assumptions kept as numbered versions, like the vision, and
// its three statements worked out from them whenever they are read. A draft is written and adopted; an adopted version
// never changes. A version read from an uploaded pro forma keeps that file's totals as targets, and every read reports
// how the model compares. The workbook can be downloaded or kept with the business's files. Businesses only: a personal
// project keeps no pro forma (ADR-098).

import { createHash } from 'node:crypto';
import type { DbPool } from '../../db/connection.js';
import { isUuid } from '../../util/uuid.js';
import { VentureError, isUniqueViolation } from '../venture-error.js';
import { inLiveNode, refusePersonal } from '../node-tx.js';
import { assumptionsForForm, cleanAssumptions, type ProFormaAssumptions } from './assumptions.js';
import { buildStatements, type Statements } from './engine.js';
import { calibrate, cleanTargets, type Calibration, type CalibrationTarget } from './calibration.js';
import { proFormaWorkbook } from './xlsx.js';

export type ProFormaStatus = 'draft' | 'current' | 'superseded';

export interface ProFormaVersion {
  version: number;
  status: ProFormaStatus;
  /** As the owner writes them: money in the currency's units. */
  assumptions: Record<string, unknown>;
  targets: Array<Omit<CalibrationTarget, 'valueCents'> & { value: number }>;
  origin: string;
  revision: number;
  adoptedAt: string | null;
  updatedAt: string;
  statements: Statements;
  /** How the model compares with the uploaded pro forma it was read from; null when it has no targets. */
  calibration: Calibration | null;
}
export interface ProFormaView {
  current: ProFormaVersion | null;
  draft: ProFormaVersion | null;
  history: Array<{ version: number; status: ProFormaStatus; adoptedAt: string | null; origin: string }>;
}

interface Row {
  version: number; status: ProFormaStatus; assumptions: ProFormaAssumptions; targets: CalibrationTarget[]; origin: string;
  revision: number; adopted_at: Date | null; updated_at: Date;
}
const COLUMNS = 'version, status, assumptions, targets, origin, revision, adopted_at, updated_at';
type Queryable = Pick<DbPool, 'query'>;

function view(r: Row): ProFormaVersion {
  const statements = buildStatements(r.assumptions);
  return {
    version: r.version, status: r.status, assumptions: assumptionsForForm(r.assumptions),
    targets: r.targets.map(({ valueCents, ...t }) => ({ ...t, value: valueCents / 100 })),
    origin: r.origin, revision: r.revision, adoptedAt: r.adopted_at ? r.adopted_at.toISOString() : null, updatedAt: r.updated_at.toISOString(),
    statements, calibration: r.targets.length ? calibrate(statements, r.targets) : null,
  };
}

function expected(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new VentureError('expectedRevision must be a whole number from 1 up');
  return v;
}

/** Assumptions and targets ready to store, checked together: targets need the horizon the assumptions set. */
export function cleanProForma(assumptions: unknown, targets: unknown): { assumptions: ProFormaAssumptions; targets: CalibrationTarget[] } {
  const a = cleanAssumptions(assumptions);
  return { assumptions: a, targets: cleanTargets(targets, a.years) };
}

export class ProFormaStore {
  constructor(private readonly pool: DbPool) {}

  /** The business, refusing a personal project; `live` also refuses an archived business, for a change. */
  private async requireBusiness(db: Queryable, nodeId: string, live = false): Promise<{ name: string }> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const { rows } = await db.query<{ name: string; kind: string; archived_at: Date | null }>('SELECT name, kind, archived_at FROM venture_nodes WHERE id = $1', [nodeId]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    refusePersonal(rows[0].kind, 'pro forma');
    if (live && rows[0].archived_at) throw new VentureError('Restore the business before changing its plan', 'conflict');
    return rows[0];
  }

  async get(nodeId: string): Promise<ProFormaView> {
    await this.requireBusiness(this.pool, nodeId);
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM venture_pro_forma_versions WHERE node_id = $1 ORDER BY version DESC`, [nodeId]);
    const pick = (status: ProFormaStatus) => { const r = rows.find(x => x.status === status); return r ? view(r) : null; };
    return {
      current: pick('current'), draft: pick('draft'),
      history: rows.map(r => ({ version: r.version, status: r.status, adoptedAt: r.adopted_at ? r.adopted_at.toISOString() : null, origin: r.origin })),
    };
  }

  /**
   * Save the draft, creating it when there is none. `expectedRevision` is the draft's revision the editor last saw, or
   * null when it saw none; a different one means somebody saved in between. `db` lets a proposal save it inside its
   * own transaction.
   */
  async saveDraft(nodeId: string, assumptions: unknown, targets: unknown, expectedRevision?: unknown, origin = 'typed', db?: Queryable): Promise<ProFormaVersion> {
    const clean = cleanProForma(assumptions, targets);
    const seen = expected(expectedRevision);
    const label = origin.trim().slice(0, 300) || 'typed';
    const work = async (client: Queryable): Promise<ProFormaVersion> => {
      const draft = await client.query<{ revision: number }>(`SELECT revision FROM venture_pro_forma_versions WHERE node_id = $1 AND status = 'draft' FOR UPDATE`, [nodeId]);
      if (draft.rows[0]) {
        if (seen !== draft.rows[0].revision) throw new VentureError('The draft changed since you opened it. Reload to see the latest.', 'conflict');
        const saved = await client.query<Row>(
          `UPDATE venture_pro_forma_versions SET assumptions = $2, targets = $3, origin = $4, revision = revision + 1, updated_at = now()
           WHERE node_id = $1 AND status = 'draft' RETURNING ${COLUMNS}`,
          [nodeId, JSON.stringify(clean.assumptions), JSON.stringify(clean.targets), label]);
        return view(saved.rows[0]!);
      }
      if (seen !== null) throw new VentureError('That draft is gone: it was adopted or discarded. Reload to see the latest.', 'conflict');
      const next = await client.query<{ v: number }>('SELECT coalesce(max(version), 0) + 1 AS v FROM venture_pro_forma_versions WHERE node_id = $1', [nodeId]);
      const made = await client.query<Row>(
        `INSERT INTO venture_pro_forma_versions (node_id, version, status, assumptions, targets, origin) VALUES ($1, $2, 'draft', $3, $4, $5) RETURNING ${COLUMNS}`,
        [nodeId, next.rows[0]!.v, JSON.stringify(clean.assumptions), JSON.stringify(clean.targets), label]);
      return view(made.rows[0]!);
    };
    if (db) {
      await this.requireBusiness(db, nodeId, true);
      return work(db);
    }
    try {
      return await inLiveNode(this.pool, nodeId, client => work(client), 'pro forma');
    } catch (err) {
      if (isUniqueViolation(err)) throw new VentureError('The pro forma changed while you were saving. Reload and try again.', 'conflict');
      throw err;
    }
  }

  async discardDraft(nodeId: string): Promise<void> {
    await inLiveNode(this.pool, nodeId, async client => {
      const gone = await client.query(`DELETE FROM venture_pro_forma_versions WHERE node_id = $1 AND status = 'draft'`, [nodeId]);
      if (gone.rowCount === 0) throw new VentureError('There is no draft to discard', 'not_found');
    });
  }

  /** The draft becomes the current version, and the one before it becomes history. Adopted assumptions never change. */
  async adopt(nodeId: string, expectedRevision?: unknown): Promise<ProFormaVersion> {
    const seen = expected(expectedRevision);
    return inLiveNode(this.pool, nodeId, async client => {
      const draft = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_pro_forma_versions WHERE node_id = $1 AND status = 'draft' FOR UPDATE`, [nodeId]);
      const row = draft.rows[0];
      if (!row) throw new VentureError('There is no draft to adopt', 'not_found');
      if (seen !== row.revision) throw new VentureError('The draft changed since you opened it. Reload to see the latest.', 'conflict');
      await client.query(`UPDATE venture_pro_forma_versions SET status = 'superseded', updated_at = now() WHERE node_id = $1 AND status = 'current'`, [nodeId]);
      const adopted = await client.query<Row>(
        `UPDATE venture_pro_forma_versions SET status = 'current', adopted_at = now(), updated_at = now() WHERE node_id = $1 AND status = 'draft' RETURNING ${COLUMNS}`, [nodeId]);
      return view(adopted.rows[0]!);
    }, 'pro forma');
  }

  /** One version (the current one when none is named) as an .xlsx workbook. */
  async workbook(nodeId: string, version?: number): Promise<{ filename: string; bytes: Buffer }> {
    const node = await this.requireBusiness(this.pool, nodeId);
    const { rows } = await this.pool.query<Row>(
      version === undefined
        ? `SELECT ${COLUMNS} FROM venture_pro_forma_versions WHERE node_id = $1 AND status = 'current'`
        : `SELECT ${COLUMNS} FROM venture_pro_forma_versions WHERE node_id = $1 AND version = $2`,
      version === undefined ? [nodeId] : [nodeId, version]);
    const row = rows[0];
    if (!row) throw new VentureError(version === undefined ? 'There is no adopted pro forma yet' : 'No such version', 'not_found');
    const statements = buildStatements(row.assumptions);
    const bytes = proFormaWorkbook(node.name, row.assumptions, statements, row.targets.length ? calibrate(statements, row.targets) : null);
    const safe = node.name.replace(/[^\p{L}\p{N} _-]/gu, ' ').replace(/\s+/g, ' ').trim() || 'Business';
    return { filename: `${safe} pro forma v${row.version}${row.status === 'draft' ? ' (draft)' : ''}.xlsx`, bytes };
  }

  /** Keeps a version's workbook with the business's files, labelled a pro forma. The same workbook is kept once. */
  async saveToFiles(nodeId: string, version?: number): Promise<{ fileId: string; filename: string; alreadyThere: boolean }> {
    const { filename, bytes } = await this.workbook(nodeId, version);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const made = await this.pool.query<{ id: string }>(
      `INSERT INTO venture_files (node_id, filename, format, kind, bytes, sha256, uploaded_from) VALUES ($1, $2, 'xlsx', 'pro_forma', $3, $4, 'projects')
       ON CONFLICT (node_id, sha256) WHERE archived_at IS NULL DO NOTHING RETURNING id`, [nodeId, filename, bytes, sha256]);
    if (made.rows[0]) return { fileId: made.rows[0].id, filename, alreadyThere: false };
    const existing = await this.pool.query<{ id: string; filename: string }>(
      'SELECT id, filename FROM venture_files WHERE node_id = $1 AND sha256 = $2 AND archived_at IS NULL', [nodeId, sha256]);
    return { fileId: existing.rows[0]!.id, filename: existing.rows[0]!.filename, alreadyThere: true };
  }
}
