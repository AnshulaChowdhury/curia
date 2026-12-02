// scorecard-store.ts — a business's weekly scorecard (ADR-089): a handful of measurables, each with a target and an owner,
// and one number per week typed in by the owner. A measurable may instead add up the same measurable of the businesses
// under it (a roll-up).
//
// A week with no number is missing, never zero, and a roll-up with any member missing is missing too, shown as "2 of 3
// reported" rather than a partial total. A week is Monday to Sunday, named by its Monday. The target in force when a number
// was entered is kept with it, so changing a target later does not repaint history. Measurables are archived, never deleted.
// The owner's console is the only caller; no agent reaches this.

import { DateTime } from 'luxon';
import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError, isUniqueViolation } from './venture-error.js';
import { inLiveNode } from './node-tx.js';
import { words } from './vision-content.js';
import { isMonday, mondayOf, shiftWeeks, weeksEndingAt } from './weeks.js';
import type { Person } from './traction-store.js';
import type { IssueStore, Issue } from './issue-store.js';

export const MAX_MEASURABLES = 40;
export const MAX_ROLLUP_MEMBERS = 40;
export const MAX_WEEKS_SHOWN = 52;
export const DEFAULT_WEEKS_SHOWN = 13;
/** How far back a number may be entered. */
export const MAX_WEEKS_BACK = 104;
export const MAX_ABS_VALUE = 1e12;

export const UNITS = ['currency', 'count', 'percent', 'hours', 'number'] as const;
export type Unit = (typeof UNITS)[number];
export const DIRECTIONS = ['at_least', 'at_most', 'between'] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const TIME_AGGS = ['sum', 'last', 'avg'] as const;
export type TimeAgg = (typeof TIME_AGGS)[number];
const NAME_INDEX = 'venture_measurables_name_idx';

export interface Measurable {
  id: string; nodeId: string; name: string; unit: Unit; currency: string | null; direction: Direction; target: number | null; targetHigh: number | null;
  owner: Person; summable: boolean; timeAgg: TimeAgg; sourceKind: 'manual' | 'rollup'; position: number; archivedAt: string | null;
}
export interface Cell {
  /** The number for the week, or null when it is missing. */
  value: number | null;
  /** Typed in by the owner (as against added up from the businesses below). */
  entered: boolean;
  /** For a roll-up: how many of its measurables have a number for the week. */
  reported?: { have: number; total: number };
  /** Whether the number meets its target; null when there is no number or no target. */
  onTrack: boolean | null;
}
export interface ScorecardRow extends Measurable {
  /** The measurables a roll-up adds up. */
  members: Array<{ id: string; name: string; nodeId: string; nodeName: string }>;
  cells: Record<string, Cell>;
}
/** A measurable of a business under this one, which a roll-up here could add up. */
export interface Candidate { id: string; name: string; nodeId: string; nodeName: string; unit: Unit; currency: string | null; sourceKind: 'manual' | 'rollup' }
export interface Scorecard {
  node: { id: string; name: string; timezone: string | null };
  /** The Monday of the week it is now in the business's timezone. */
  currentWeek: string;
  /** The weeks shown, oldest first. */
  weeks: string[];
  rows: ScorecardRow[];
  candidates: Candidate[];
}

export interface MeasurableInput {
  name?: unknown; unit?: unknown; currency?: unknown; direction?: unknown; target?: unknown; targetHigh?: unknown; owner?: unknown;
  summable?: unknown; timeAgg?: unknown; memberIds?: unknown;
}

type Queryable = Pick<DbPool, 'query'>;

interface NodeInfo { id: string; name: string; timezone: string | null }
interface MRow {
  id: string; node_id: string; name: string; unit: Unit; currency: string | null; direction: Direction; target: number | null; target_high: number | null;
  owner: Person; summable: boolean; time_agg: TimeAgg; source_kind: 'manual' | 'rollup'; position: number; archived_at: Date | null;
}
const M_COLUMNS = `id, node_id, name, unit, currency, direction, target::float8 AS target, target_high::float8 AS target_high, owner, summable, time_agg, source_kind, position, archived_at`;
const measurable = (r: MRow): Measurable => ({
  id: r.id, nodeId: r.node_id, name: r.name, unit: r.unit, currency: r.currency, direction: r.direction, target: r.target, targetHigh: r.target_high,
  owner: r.owner, summable: r.summable, timeAgg: r.time_agg, sourceKind: r.source_kind, position: r.position, archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
});

/** Whether a number meets a target. No target means nothing to meet; null. */
export function meetsTarget(value: number | null, direction: Direction, target: number | null, targetHigh: number | null): boolean | null {
  if (value === null || target === null) return null;
  if (direction === 'at_least') return value >= target;
  if (direction === 'at_most') return value <= target;
  return value >= target && value <= (targetHigh ?? target);
}

function name(v: unknown): string {
  const text = words(v, 'The name', 120).replace(/\s+/g, ' ').trim();
  if (text === '') throw new VentureError('Give the measurable a name');
  return text;
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new VentureError(`${what} must be one of ${allowed.join(', ')}`);
  return v as T;
}
function amount(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MAX_ABS_VALUE) throw new VentureError(`${what} must be a number`);
  // The database keeps four decimals; round here so what is shown is what is kept.
  return Math.round(v * 10_000) / 10_000;
}
function optionalAmount(v: unknown, what: string): number | null {
  return v === undefined || v === null || v === '' ? null : amount(v, what);
}
function currencyOf(unit: Unit, v: unknown): string | null {
  if (unit !== 'currency') {
    if (v !== undefined && v !== null && v !== '') throw new VentureError('Only a money measurable has a currency');
    return null;
  }
  if (typeof v !== 'string' || !/^[A-Za-z]{3}$/.test(v)) throw new VentureError('currency must be a three-letter code such as CAD');
  return v.toUpperCase();
}
const defaultSummable = (unit: Unit): boolean => unit === 'currency' || unit === 'count' || unit === 'hours';

export class ScorecardStore {
  constructor(
    private readonly pool: DbPool,
    private readonly issues: Pick<IssueStore, 'createFrom'>,
    /** The instance's timezone, for a business that names none: which week is the current one. */
    private readonly defaultTimezone = 'UTC',
  ) {}

  // -- reading --------------------------------------------------------------------------------------------------

  async scorecard(nodeId: string, weeksShown?: unknown, ending?: unknown): Promise<Scorecard> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const node = await this.node(this.pool, nodeId);
    const current = this.currentWeek(node);
    const count = weeksShown === undefined || weeksShown === '' ? DEFAULT_WEEKS_SHOWN : Number(weeksShown);
    if (!Number.isInteger(count) || count < 1 || count > MAX_WEEKS_SHOWN) throw new VentureError(`weeks must be a whole number from 1 to ${MAX_WEEKS_SHOWN}`);
    let last = current;
    if (ending !== undefined && ending !== '') {
      if (typeof ending !== 'string' || !isMonday(ending)) throw new VentureError('ending must be the Monday of a week');
      if (ending > current) throw new VentureError('ending cannot be in the future');
      last = ending;
    }
    const weeks = weeksEndingAt(last, count);

    const rows = await this.pool.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE node_id = $1 ORDER BY (archived_at IS NOT NULL), position, lower(name), id`, [nodeId]);
    const ids = rows.rows.map(r => r.id);
    const rollupIds = rows.rows.filter(r => r.source_kind === 'rollup').map(r => r.id);

    const stored = await this.values(this.pool, ids, weeks);
    const leaves = await this.leavesOf(this.pool, rollupIds);
    const leafIds = [...new Set([...leaves.values()].flat())];
    const leafValues = await this.values(this.pool, leafIds, weeks);
    const members = await this.pool.query<{ parent_id: string; id: string; name: string; node_id: string; node_name: string }>(
      `SELECT m.parent_id, c.id, c.name, c.node_id, n.name AS node_name
       FROM venture_rollup_members m JOIN venture_measurables c ON c.id = m.child_id JOIN venture_nodes n ON n.id = c.node_id
       WHERE m.parent_id = ANY($1::uuid[]) ORDER BY n.name, c.name, c.id`, [rollupIds]);

    const result: ScorecardRow[] = rows.rows.map((r) => {
      const m = measurable(r);
      const cells: Record<string, Cell> = {};
      for (const week of weeks) {
        if (r.source_kind === 'manual') {
          const v = stored.get(`${r.id}|${week}`);
          const snap = v?.snapshot ?? { direction: m.direction, target: m.target, targetHigh: m.targetHigh };
          cells[week] = { value: v?.value ?? null, entered: v !== undefined, onTrack: meetsTarget(v?.value ?? null, snap.direction, snap.target, snap.targetHigh) };
        } else {
          const own = leaves.get(r.id) ?? [];
          const got = own.flatMap(id => { const v = leafValues.get(`${id}|${week}`); return v ? [v.value] : []; });
          const complete = own.length > 0 && got.length === own.length;
          const value = complete ? Math.round(got.reduce((a, b) => a + b, 0) * 10_000) / 10_000 : null;
          cells[week] = { value, entered: false, reported: { have: got.length, total: own.length }, onTrack: meetsTarget(value, m.direction, m.target, m.targetHigh) };
        }
      }
      return { ...m, members: members.rows.filter(x => x.parent_id === r.id).map(x => ({ id: x.id, name: x.name, nodeId: x.node_id, nodeName: x.node_name })), cells };
    });

    const candidates = await this.pool.query<{ id: string; name: string; node_id: string; node_name: string; unit: Unit; currency: string | null; source_kind: 'manual' | 'rollup' }>(
      `WITH RECURSIVE down AS (
         SELECT id FROM venture_nodes WHERE parent_id = $1 AND archived_at IS NULL
         UNION ALL
         SELECT n.id FROM venture_nodes n JOIN down ON n.parent_id = down.id WHERE n.archived_at IS NULL
       )
       SELECT m.id, m.name, m.node_id, n.name AS node_name, m.unit, m.currency, m.source_kind
       FROM venture_measurables m JOIN down ON down.id = m.node_id JOIN venture_nodes n ON n.id = m.node_id
       WHERE m.archived_at IS NULL AND m.summable ORDER BY n.name, m.name, m.id`, [nodeId]);

    return {
      node: { id: node.id, name: node.name, timezone: node.timezone }, currentWeek: current, weeks, rows: result,
      candidates: candidates.rows.map(c => ({ id: c.id, name: c.name, nodeId: c.node_id, nodeName: c.node_name, unit: c.unit, currency: c.currency, sourceKind: c.source_kind })),
    };
  }

  // -- measurables ----------------------------------------------------------------------------------------------

  async createMeasurable(nodeId: string, input: MeasurableInput): Promise<Measurable> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const unit = oneOf(input.unit, UNITS, 'unit');
    const memberIds = input.memberIds === undefined || input.memberIds === null ? null : input.memberIds;
    const direction = input.direction === undefined ? 'at_least' : oneOf(input.direction, DIRECTIONS, 'direction');
    const target = optionalAmount(input.target, 'The target');
    const targetHigh = optionalAmount(input.targetHigh, 'The high target');
    if (direction === 'between' && target !== null && (targetHigh === null || targetHigh < target)) throw new VentureError('A range needs a high target at least as big as the low one');
    const values = {
      name: name(input.name), unit, currency: currencyOf(unit, input.currency), owner: oneOf(input.owner, ['owner', 'curia'] as const, 'owner'),
      timeAgg: input.timeAgg === undefined ? 'sum' : oneOf(input.timeAgg, TIME_AGGS, 'timeAgg'),
      summable: memberIds !== null ? true : input.summable === undefined ? defaultSummable(unit) : bool(input.summable, 'summable'),
    };
    try {
      return await inLiveNode(this.pool, nodeId, async (client) => {
        const count = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM venture_measurables WHERE node_id = $1 AND archived_at IS NULL', [nodeId]);
        if (count.rows[0]!.n >= MAX_MEASURABLES) throw new VentureError(`There are already ${MAX_MEASURABLES} measurables`, 'conflict');
        const next = await client.query<{ p: number }>('SELECT coalesce(max(position) + 1, 0)::int AS p FROM venture_measurables WHERE node_id = $1', [nodeId]);
        const made = await client.query<MRow>(
          `INSERT INTO venture_measurables (node_id, name, unit, currency, direction, target, target_high, owner, summable, time_agg, source_kind, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${M_COLUMNS}`,
          [nodeId, values.name, values.unit, values.currency, direction, target, targetHigh, values.owner, values.summable, values.timeAgg, memberIds !== null ? 'rollup' : 'manual', next.rows[0]!.p]);
        const row = made.rows[0]!;
        if (memberIds !== null) await this.replaceMembers(client, row, memberIds);
        return measurable(row);
      });
    } catch (err) {
      if (isUniqueViolation(err, NAME_INDEX)) throw new VentureError('A measurable with that name is already on the scorecard', 'conflict');
      throw err;
    }
  }

  /**
   * Change a measurable's words, target, owner or how it adds up. Its unit can change only while it has no numbers and is not
   * part of a roll-up. The target shown for weeks already entered does not change.
   */
  async updateMeasurable(id: string, patch: MeasurableInput): Promise<Measurable> {
    if (!isUuid(id)) throw new VentureError('A measurable id is required');
    const nodeId = await this.nodeOf(id);
    try {
      return await inLiveNode(this.pool, nodeId, async (client) => {
        const found = await client.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE id = $1 FOR UPDATE`, [id]);
        const row = found.rows[0];
        if (!row) throw new VentureError('No such measurable', 'not_found');
        const sets: string[] = [];
        const values: unknown[] = [id];
        const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
        if (patch.name !== undefined) set('name', name(patch.name));
        if (patch.owner !== undefined) set('owner', oneOf(patch.owner, ['owner', 'curia'] as const, 'owner'));
        if (patch.timeAgg !== undefined) set('time_agg', oneOf(patch.timeAgg, TIME_AGGS, 'timeAgg'));
        const direction = patch.direction === undefined ? row.direction : oneOf(patch.direction, DIRECTIONS, 'direction');
        const target = patch.target === undefined ? row.target : optionalAmount(patch.target, 'The target');
        const targetHigh = patch.targetHigh === undefined ? row.target_high : optionalAmount(patch.targetHigh, 'The high target');
        if (direction === 'between' && target !== null && (targetHigh === null || targetHigh < target)) throw new VentureError('A range needs a high target at least as big as the low one');
        if (direction !== row.direction) set('direction', direction);
        if (target !== row.target) set('target', target);
        if (targetHigh !== row.target_high) set('target_high', targetHigh);
        if (patch.summable !== undefined) {
          const summable = row.source_kind === 'rollup' ? true : bool(patch.summable, 'summable');
          if (!summable && row.summable && await this.isMember(client, id)) throw new VentureError('It is added up in a roll-up. Take it out of there first.', 'conflict');
          if (summable !== row.summable) set('summable', summable);
        }
        if (patch.unit !== undefined || patch.currency !== undefined) {
          const unit = patch.unit === undefined ? row.unit : oneOf(patch.unit, UNITS, 'unit');
          // A currency carries over only to a money measurable; changing to another unit drops it.
          const currency = currencyOf(unit, patch.currency !== undefined ? patch.currency : unit === 'currency' ? row.currency : null);
          if (unit !== row.unit || currency !== row.currency) {
            const used = await client.query<{ n: number }>(
              `SELECT (SELECT count(*) FROM venture_metric_values WHERE measurable_id = $1) + (SELECT count(*) FROM venture_rollup_members WHERE parent_id = $1 OR child_id = $1) AS n`, [id]);
            if (Number(used.rows[0]!.n) > 0) throw new VentureError('It already has numbers or is part of a roll-up, so its unit cannot change', 'conflict');
            set('unit', unit);
            set('currency', currency);
          }
        }
        if (sets.length > 0) await client.query(`UPDATE venture_measurables SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
        const after = await client.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE id = $1`, [id]);
        return measurable(after.rows[0]!);
      });
    } catch (err) {
      if (isUniqueViolation(err, NAME_INDEX)) throw new VentureError('A measurable with that name is already on the scorecard', 'conflict');
      throw err;
    }
  }

  /** Put a measurable away. It keeps its numbers. One that a roll-up adds up must come out of the roll-up first. */
  async archiveMeasurable(id: string): Promise<Measurable> {
    return this.setArchived(id, true);
  }

  async restoreMeasurable(id: string): Promise<Measurable> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, archive: boolean): Promise<Measurable> {
    if (!isUuid(id)) throw new VentureError('A measurable id is required');
    const nodeId = await this.nodeOf(id);
    try {
      return await inLiveNode(this.pool, nodeId, async (client) => {
        const found = await client.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE id = $1 FOR UPDATE`, [id]);
        const row = found.rows[0];
        if (!row) throw new VentureError('No such measurable', 'not_found');
        if (archive && row.archived_at === null && await this.isMember(client, id)) throw new VentureError('A roll-up adds it up. Take it out of the roll-up first.', 'conflict');
        if (!archive && row.archived_at !== null && row.source_kind === 'rollup') {
          const away = await client.query(
            `SELECT 1 FROM venture_rollup_members m JOIN venture_measurables c ON c.id = m.child_id WHERE m.parent_id = $1 AND c.archived_at IS NOT NULL LIMIT 1`, [id]);
          if (away.rows.length > 0) throw new VentureError('A measurable it adds up is archived. Restore it, or change what this adds up, first.', 'conflict');
        }
        await client.query(`UPDATE venture_measurables SET archived_at = ${archive ? 'coalesce(archived_at, now())' : 'NULL'}, updated_at = now() WHERE id = $1`, [id]);
        const after = await client.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE id = $1`, [id]);
        return measurable(after.rows[0]!);
      });
    } catch (err) {
      if (isUniqueViolation(err, NAME_INDEX)) throw new VentureError('A measurable with that name is already on the scorecard', 'conflict');
      throw err;
    }
  }

  // -- numbers --------------------------------------------------------------------------------------------------

  /** Type in the number for a week, or clear it (null) to leave the week missing. Only a measurable that is typed in takes one. */
  async setValue(id: string, week: unknown, value: unknown): Promise<Cell> {
    if (!isUuid(id)) throw new VentureError('A measurable id is required');
    if (typeof week !== 'string' || !isMonday(week)) throw new VentureError('week must be the Monday of a week, written YYYY-MM-DD');
    const clearing = value === null;
    const number = clearing ? null : amount(value, 'The number');
    const nodeId = await this.nodeOf(id);
    return inLiveNode(this.pool, nodeId, async (client, node) => {
      const found = await client.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE id = $1 FOR UPDATE`, [id]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such measurable', 'not_found');
      if (row.archived_at) throw new VentureError('Restore the measurable before entering numbers', 'conflict');
      if (row.source_kind !== 'manual') throw new VentureError('A roll-up adds up the businesses below it. Enter the numbers there.', 'conflict');
      const current = this.currentWeek(node);
      if (week > current) throw new VentureError('That week has not started yet');
      if (week < shiftWeeks(current, -MAX_WEEKS_BACK)) throw new VentureError(`Numbers can go back ${MAX_WEEKS_BACK} weeks`);
      if (clearing) {
        await client.query('DELETE FROM venture_metric_values WHERE measurable_id = $1 AND period_start = $2', [id, week]);
        return { value: null, entered: false, onTrack: null };
      }
      const snapshot = { direction: row.direction, target: row.target, targetHigh: row.target_high };
      await client.query(
        `INSERT INTO venture_metric_values (measurable_id, period_start, override_value, overridden_at, target_snapshot)
         VALUES ($1, $2, $3, now(), $4::jsonb)
         ON CONFLICT (measurable_id, period_start) DO UPDATE
           SET override_value = EXCLUDED.override_value, overridden_at = now(), target_snapshot = EXCLUDED.target_snapshot, updated_at = now()`,
        [id, week, number, JSON.stringify(snapshot)]);
      return { value: number, entered: true, onTrack: meetsTarget(number, row.direction, row.target, row.target_high) };
    });
  }

  // -- roll-ups -------------------------------------------------------------------------------------------------

  /** Replace what a roll-up adds up. */
  async setMembers(rollupId: string, memberIds: unknown): Promise<Measurable> {
    if (!isUuid(rollupId)) throw new VentureError('A measurable id is required');
    const nodeId = await this.nodeOf(rollupId);
    return inLiveNode(this.pool, nodeId, async (client) => {
      const found = await client.query<MRow>(`SELECT ${M_COLUMNS} FROM venture_measurables WHERE id = $1 FOR UPDATE`, [rollupId]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such measurable', 'not_found');
      if (row.source_kind !== 'rollup') throw new VentureError('Only a roll-up adds up other measurables', 'conflict');
      if (row.archived_at) throw new VentureError('Restore the measurable first', 'conflict');
      await this.replaceMembers(client, row, memberIds);
      return measurable(row);
    });
  }

  /**
   * Check and store the members of a roll-up: each is a live, summable measurable of a business under the roll-up's own, with
   * its unit and currency; none is added twice, directly or through another roll-up; and none leads back to the roll-up.
   */
  private async replaceMembers(db: Queryable, rollup: MRow, memberIds: unknown): Promise<void> {
    if (!Array.isArray(memberIds) || memberIds.length === 0) throw new VentureError('Choose at least one measurable to add up');
    if (memberIds.length > MAX_ROLLUP_MEMBERS) throw new VentureError(`A roll-up can add up at most ${MAX_ROLLUP_MEMBERS} measurables`);
    if (!memberIds.every(isUuid)) throw new VentureError('Every member must be a measurable id');
    const ids = memberIds as string[];
    if (new Set(ids).size !== ids.length) throw new VentureError('A measurable can be chosen only once');
    const found = await db.query<MRow & { under: boolean }>(
      `WITH RECURSIVE down AS (
         SELECT id FROM venture_nodes WHERE parent_id = $2 AND archived_at IS NULL
         UNION ALL
         SELECT n.id FROM venture_nodes n JOIN down ON n.parent_id = down.id WHERE n.archived_at IS NULL
       )
       SELECT ${M_COLUMNS}, (node_id IN (SELECT id FROM down)) AS under FROM venture_measurables WHERE id = ANY($1::uuid[])`, [ids, rollup.node_id]);
    if (found.rows.length !== ids.length) throw new VentureError('No such measurable', 'not_found');
    for (const m of found.rows) {
      if (!m.under) throw new VentureError(`"${m.name}" is not in a business under this one`, 'conflict');
      if (m.archived_at) throw new VentureError(`"${m.name}" is archived`, 'conflict');
      if (!m.summable) throw new VentureError(`"${m.name}" cannot be added to others`, 'conflict');
      if (m.unit !== rollup.unit || m.currency !== rollup.currency) throw new VentureError(`"${m.name}" is not in the same unit`, 'conflict');
    }
    // Each member stands for its own leaves; the same leaf twice would count it twice, and the roll-up itself among them is a loop.
    if ((await this.reachable(db, ids)).has(rollup.id)) throw new VentureError('That would make the roll-up add up itself', 'conflict');
    const expansions = await this.leavesOf(db, ids, true);
    const seen = new Set<string>();
    for (const id of ids) {
      for (const leaf of expansions.get(id) ?? []) {
        if (seen.has(leaf)) throw new VentureError('Two of those add up the same numbers, so it would count twice', 'conflict');
        seen.add(leaf);
      }
    }
    await db.query('DELETE FROM venture_rollup_members WHERE parent_id = $1', [rollup.id]);
    await db.query('INSERT INTO venture_rollup_members (parent_id, child_id) SELECT $1, unnest($2::uuid[])', [rollup.id, ids]);
  }

  // -- off track ------------------------------------------------------------------------------------------------

  /** Raise an issue about a week that missed its target. One issue per measurable and week stays open at a time. */
  async raiseIssue(id: string, week: unknown): Promise<Issue> {
    if (!isUuid(id)) throw new VentureError('A measurable id is required');
    if (typeof week !== 'string' || !isMonday(week)) throw new VentureError('week must be the Monday of a week, written YYYY-MM-DD');
    const nodeId = await this.nodeOf(id);
    const card = await this.scorecard(nodeId, 1, week);
    const row = card.rows.find(r => r.id === id);
    if (!row) throw new VentureError('No such measurable', 'not_found');
    const cell = row.cells[week]!;
    if (cell.onTrack !== false) throw new VentureError(cell.value === null ? 'That week has no number yet' : 'That week met its target', 'conflict');
    const range = row.direction === 'between' ? `${row.target} to ${row.targetHigh}` : `${row.direction === 'at_least' ? 'at least' : 'at most'} ${row.target}`;
    return this.issues.createFrom(nodeId, {
      title: `${row.name} off track, week of ${week}`,
      detail: `${row.name} was ${cell.value} for the week of ${week}. The target is ${range}.`,
      horizon: 'short_term',
    }, { source: 'scorecard', sourceRef: `${id}:${week}` });
  }

  // -- helpers --------------------------------------------------------------------------------------------------

  private async node(db: Queryable, nodeId: string): Promise<NodeInfo> {
    const { rows } = await db.query<NodeInfo>('SELECT id, name, timezone FROM venture_nodes WHERE id = $1', [nodeId]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    return rows[0];
  }

  private async nodeOf(measurableId: string): Promise<string> {
    const { rows } = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_measurables WHERE id = $1', [measurableId]);
    if (!rows[0]) throw new VentureError('No such measurable', 'not_found');
    return rows[0].node_id;
  }

  private currentWeek(node: { timezone: string | null }): string {
    const today = DateTime.now().setZone(node.timezone ?? this.defaultTimezone).toISODate() ?? new Date().toISOString().slice(0, 10);
    return mondayOf(today);
  }

  private async isMember(db: Queryable, id: string): Promise<boolean> {
    // Only a roll-up that is still on the scorecard counts: an archived one no longer adds anything up.
    const { rows } = await db.query(
      `SELECT 1 FROM venture_rollup_members m JOIN venture_measurables p ON p.id = m.parent_id WHERE m.child_id = $1 AND p.archived_at IS NULL LIMIT 1`, [id]);
    return rows.length > 0;
  }

  /** The numbers typed in for these measurables in these weeks, keyed `id|week`. */
  private async values(db: Queryable, ids: string[], weeks: string[]): Promise<Map<string, { value: number; snapshot: { direction: Direction; target: number | null; targetHigh: number | null } | null }>> {
    const out = new Map<string, { value: number; snapshot: { direction: Direction; target: number | null; targetHigh: number | null } | null }>();
    if (ids.length === 0) return out;
    const { rows } = await db.query<{ measurable_id: string; period_start: string; value: number; target_snapshot: { direction: Direction; target: number | null; targetHigh: number | null } | null }>(
      `SELECT measurable_id, to_char(period_start, 'YYYY-MM-DD') AS period_start, override_value::float8 AS value, target_snapshot
       FROM venture_metric_values WHERE measurable_id = ANY($1::uuid[]) AND period_start = ANY($2::date[]) AND override_value IS NOT NULL`, [ids, weeks]);
    for (const r of rows) out.set(`${r.measurable_id}|${r.period_start}`, { value: r.value, snapshot: r.target_snapshot });
    return out;
  }

  /** Every measurable these lead to by way of roll-ups, themselves included. */
  private async reachable(db: Queryable, ids: string[]): Promise<Set<string>> {
    const { rows } = await db.query<{ node: string }>(
      `WITH RECURSIVE r AS (
         SELECT unnest($1::uuid[]) AS node
         UNION
         SELECT m.child_id FROM r JOIN venture_rollup_members m ON m.parent_id = r.node
       ) SELECT node FROM r`, [ids]);
    return new Set(rows.map(r => r.node));
  }

  /**
   * The typed-in measurables each roll-up finally adds up, following roll-ups of roll-ups. With `includeSelf`, a typed-in
   * measurable stands for itself, so the same call checks the members a roll-up is about to be given.
   */
  private async leavesOf(db: Queryable, ids: string[], includeSelf = false): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (ids.length === 0) return out;
    const { rows } = await db.query<{ root: string; leaf: string }>(
      `WITH RECURSIVE r AS (
         SELECT x.id AS root, x.id AS node FROM venture_measurables x WHERE x.id = ANY($1::uuid[])
         UNION
         SELECT r.root, m.child_id FROM r JOIN venture_rollup_members m ON m.parent_id = r.node
       )
       SELECT r.root, r.node AS leaf FROM r JOIN venture_measurables x ON x.id = r.node
       WHERE x.source_kind = 'manual' AND ($2::boolean OR r.node <> r.root) ORDER BY r.root, r.node`, [ids, includeSelf]);
    for (const r of rows) out.set(r.root, [...(out.get(r.root) ?? []), r.leaf]);
    return out;
  }
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new VentureError(`${what} must be true or false`);
  return v;
}
