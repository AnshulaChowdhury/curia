// metric-store.ts — the data sources behind the scorecard and what their runs did (ADR-092). Everything here is the owner's:
// a source is made, switched on or off and run from the console. The store holds no credentials; a connector reaches its
// own system through the connection that already exists for it.

import type { DbPool } from '../../db/connection.js';
import { isUuid } from '../../util/uuid.js';
import { VentureError, isUniqueViolation } from '../venture-error.js';
import { words } from '../vision-content.js';
import type { SourceResolver } from '../scorecard-store.js';
import { SOURCE_KINDS, type CollectRequest, type ConnectorRegistry, type MeasureSpec, type Point, type SourceKind } from './connector.js';

/** A run that has not moved for this long is taken to have died. */
export const STALE_RUN_MS = 15 * 60_000;

export interface Source {
  id: string; kind: SourceKind; name: string; enabled: boolean; lastSuccessAt: string | null; lastError: string | null;
  consecutiveFailures: number; nextAttemptAt: string; measurables: number; createdAt: string;
}
export interface Run {
  id: string; sourceId: string; trigger: 'schedule' | 'manual' | 'backfill'; status: 'running' | 'ok' | 'failed' | 'expired';
  windowStart: string | null; windowEnd: string | null; startedAt: string; finishedAt: string | null; measurables: number; pointsWritten: number; error: string | null;
}

interface SourceRow {
  id: string; kind: SourceKind; name: string; enabled: boolean; last_success_at: Date | null; last_error: string | null;
  consecutive_failures: number; next_attempt_at: Date; measurables: string; created_at: Date;
}
const SOURCE_SQL = `SELECT s.id, s.kind, s.name, s.enabled, s.last_success_at, s.last_error, s.consecutive_failures, s.next_attempt_at, s.created_at,
  (SELECT count(*) FROM venture_measurables m WHERE m.source_id = s.id AND m.archived_at IS NULL) AS measurables
  FROM venture_metric_sources s`;
const source = (r: SourceRow): Source => ({
  id: r.id, kind: r.kind, name: r.name, enabled: r.enabled, lastSuccessAt: r.last_success_at?.toISOString() ?? null, lastError: r.last_error,
  consecutiveFailures: r.consecutive_failures, nextAttemptAt: r.next_attempt_at.toISOString(), measurables: Number(r.measurables), createdAt: r.created_at.toISOString(),
});

interface RunRow {
  id: string; source_id: string; trigger: Run['trigger']; status: Run['status']; window_start: string | null; window_end: string | null;
  started_at: Date; finished_at: Date | null; measurables: number; points_written: number; error: string | null;
}
const RUN_SQL = `SELECT id, source_id, trigger, status, to_char(window_start, 'YYYY-MM-DD') AS window_start, to_char(window_end, 'YYYY-MM-DD') AS window_end,
  started_at, finished_at, measurables, points_written, error FROM venture_metric_runs`;
const run = (r: RunRow): Run => ({
  id: r.id, sourceId: r.source_id, trigger: r.trigger, status: r.status, windowStart: r.window_start, windowEnd: r.window_end,
  startedAt: r.started_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, measurables: r.measurables, pointsWritten: r.points_written, error: r.error,
});

/** What a failed run says, short and without anything that looks like a secret. */
export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'The run failed';
  try {
    return words(raw, 'The error', 600).slice(0, 600);
  } catch {
    return 'The run failed';
  }
}

export class MetricStore implements SourceResolver {
  private connectors: ConnectorRegistry = new Map();

  constructor(private readonly pool: DbPool) {}

  /** Connectors become known once the systems they read are wired; until then no measurable can be pulled from one. */
  useConnectors(connectors: ConnectorRegistry): void { this.connectors = connectors; }
  connectorFor(kind: SourceKind) { return this.connectors.get(kind) ?? null; }
  measuresOf(kind: SourceKind): readonly MeasureSpec[] { return this.connectors.get(kind)?.measures() ?? []; }

  // -- sources --------------------------------------------------------------------------------------------------

  async sources(): Promise<Source[]> {
    const { rows } = await this.pool.query<SourceRow>(`${SOURCE_SQL} ORDER BY s.created_at, s.id`);
    return rows.map(source);
  }

  async source(id: string): Promise<Source> {
    if (!isUuid(id)) throw new VentureError('A source id is required');
    const { rows } = await this.pool.query<SourceRow>(`${SOURCE_SQL} WHERE s.id = $1`, [id]);
    if (!rows[0]) throw new VentureError('No such source', 'not_found');
    return source(rows[0]);
  }

  async createSource(input: { kind?: unknown; name?: unknown }): Promise<Source> {
    if (typeof input.kind !== 'string' || !(SOURCE_KINDS as readonly string[]).includes(input.kind)) throw new VentureError(`kind must be one of ${SOURCE_KINDS.join(', ')}`);
    if (!this.connectors.has(input.kind as SourceKind)) throw new VentureError('That kind of source is not available here', 'conflict');
    const name = input.name === undefined ? 'QuickBooks' : words(input.name, 'The name', 120).trim();
    if (name === '') throw new VentureError('Give the source a name');
    try {
      const { rows } = await this.pool.query<{ id: string }>('INSERT INTO venture_metric_sources (kind, name) VALUES ($1, $2) RETURNING id', [input.kind, name]);
      return await this.source(rows[0]!.id);
    } catch (err) {
      if (isUniqueViolation(err)) throw new VentureError('There is already a source of that kind', 'conflict');
      throw err;
    }
  }

  async updateSource(id: string, patch: { enabled?: unknown; name?: unknown }): Promise<Source> {
    await this.source(id);
    const sets: string[] = [];
    const values: unknown[] = [id];
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new VentureError('enabled must be true or false');
      values.push(patch.enabled);
      sets.push(`enabled = $${values.length}`);
      // Switching a source back on makes it due now, with a clean slate for backing off.
      if (patch.enabled) sets.push('next_attempt_at = now()', 'consecutive_failures = 0');
    }
    if (patch.name !== undefined) {
      const name = words(patch.name, 'The name', 120).trim();
      if (name === '') throw new VentureError('Give the source a name');
      values.push(name);
      sets.push(`name = $${values.length}`);
    }
    if (sets.length > 0) await this.pool.query(`UPDATE venture_metric_sources SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
    return this.source(id);
  }

  async runs(sourceId: string, limit = 10): Promise<Run[]> {
    await this.source(sourceId);
    const { rows } = await this.pool.query<RunRow>(`${RUN_SQL} WHERE source_id = $1 ORDER BY started_at DESC, id LIMIT $2`, [sourceId, limit]);
    return rows.map(run);
  }

  /** Sources switched on and due. */
  async due(): Promise<Source[]> {
    const { rows } = await this.pool.query<SourceRow>(`${SOURCE_SQL} WHERE s.enabled AND s.next_attempt_at <= now() ORDER BY s.next_attempt_at, s.id`);
    return rows.map(source);
  }

  // -- a measurable pulled from a source ------------------------------------------------------------------------

  async resolve(sourceId: string, measureKey: string, params: unknown): ReturnType<SourceResolver['resolve']> {
    const src = await this.source(sourceId);
    const connector = this.connectors.get(src.kind);
    if (!connector) throw new VentureError('That kind of source is not available here', 'conflict');
    const spec = connector.measures().find(m => m.key === measureKey);
    if (!spec) throw new VentureError(`${src.name} does not offer "${measureKey}"`);
    return { unit: spec.unit, summable: spec.summable, timeAgg: spec.timeAgg, params: connector.validate(measureKey, params) };
  }

  // -- runs -----------------------------------------------------------------------------------------------------

  /**
   * Start a run, or say there is one already. A run that stopped moving is expired first, so a crash cannot block the source for good.
   * Returns null when another run of the source is working.
   */
  async begin(sourceId: string, trigger: Run['trigger'], windowStart: string, windowEnd: string): Promise<Run | null> {
    await this.pool.query(
      `UPDATE venture_metric_runs SET status = 'expired', finished_at = now(), error = 'The run stopped moving and was given up on'
       WHERE source_id = $1 AND status = 'running' AND heartbeat_at < now() - ($2::int * interval '1 millisecond')`, [sourceId, STALE_RUN_MS]);
    try {
      const { rows } = await this.pool.query<RunRow>(
        `INSERT INTO venture_metric_runs (source_id, trigger, window_start, window_end) VALUES ($1, $2, $3, $4)
         RETURNING id, source_id, trigger, status, to_char(window_start, 'YYYY-MM-DD') AS window_start, to_char(window_end, 'YYYY-MM-DD') AS window_end, started_at, finished_at, measurables, points_written, error`,
        [sourceId, trigger, windowStart, windowEnd]);
      return run(rows[0]!);
    } catch (err) {
      if (isUniqueViolation(err, 'venture_metric_runs_one_running_idx')) return null;
      throw err;
    }
  }

  /** The measurables of live businesses that a source is to fill, with the weeks (Mondays) each may be asked for. */
  async requests(sourceId: string): Promise<CollectRequest[]> {
    const { rows } = await this.pool.query<{ id: string; measure_key: string; params: Record<string, string> }>(
      `SELECT m.id, m.measure_key, m.params FROM venture_measurables m JOIN venture_nodes n ON n.id = m.node_id
       WHERE m.source_id = $1 AND m.archived_at IS NULL AND n.archived_at IS NULL ORDER BY m.id`, [sourceId]);
    return rows.map(r => ({ measurableId: r.id, measureKey: r.measure_key, params: r.params }));
  }

  /** Keep what a run found. The owner's own numbers are untouched; a failed run never reaches here, so the old values stand. */
  async write(runId: string, points: Point[]): Promise<number> {
    if (points.length === 0) return 0;
    const { rowCount } = await this.pool.query(
      `INSERT INTO venture_metric_values (measurable_id, period_start, value, state, provisional, computed_at, run_id, target_snapshot)
       SELECT p.measurable_id, p.week, p.value, p.state, p.provisional, now(), $1,
              jsonb_build_object('direction', m.direction, 'target', m.target, 'targetHigh', m.target_high)
       FROM unnest($2::uuid[], $3::date[], $4::numeric[], $5::text[], $6::boolean[]) AS p(measurable_id, week, value, state, provisional)
       JOIN venture_measurables m ON m.id = p.measurable_id AND m.source_id IS NOT NULL
       ON CONFLICT (measurable_id, period_start) DO UPDATE
         SET value = EXCLUDED.value, state = EXCLUDED.state, provisional = EXCLUDED.provisional, computed_at = EXCLUDED.computed_at, run_id = EXCLUDED.run_id,
             target_snapshot = CASE WHEN venture_metric_values.override_value IS NULL AND (venture_metric_values.provisional OR venture_metric_values.target_snapshot IS NULL)
                                    THEN EXCLUDED.target_snapshot ELSE venture_metric_values.target_snapshot END,
             updated_at = now()`,
      [runId, points.map(p => p.measurableId), points.map(p => p.week), points.map(p => p.value), points.map(p => p.state), points.map(p => p.provisional)]);
    await this.pool.query('UPDATE venture_metric_runs SET heartbeat_at = now() WHERE id = $1', [runId]);
    return rowCount ?? 0;
  }

  async finish(runId: string, sourceId: string, result: { ok: true; measurables: number; points: number } | { ok: false; error: string }, nextAfterMs: number): Promise<void> {
    if (result.ok) {
      await this.pool.query(`UPDATE venture_metric_runs SET status = 'ok', finished_at = now(), measurables = $2, points_written = $3 WHERE id = $1`, [runId, result.measurables, result.points]);
      await this.pool.query(
        `UPDATE venture_metric_sources SET last_success_at = now(), last_error = NULL, consecutive_failures = 0,
           next_attempt_at = now() + ($2::int * interval '1 millisecond'), updated_at = now() WHERE id = $1`, [sourceId, nextAfterMs]);
      return;
    }
    await this.pool.query(`UPDATE venture_metric_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`, [runId, result.error]);
    await this.pool.query(
      `UPDATE venture_metric_sources SET last_error = $2, consecutive_failures = consecutive_failures + 1,
         next_attempt_at = now() + ($3::int * interval '1 millisecond'), updated_at = now() WHERE id = $1`, [sourceId, result.error, nextAfterMs]);
  }
}
