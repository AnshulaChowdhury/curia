// meeting-store.ts — a business's meetings (ADR-090, ADR-091). The weekly meeting walks the plan in a fixed order: check-in,
// scorecard, rocks, headlines, to-dos, issues, wrap-up. A quarterly or yearly planning meeting looks back at a quarter and
// forward to the next: review the rocks (and, yearly, the year's goals), rate six parts of the business, look at the vision,
// set the next quarter's rocks, take the issues, wrap up. While a meeting is open the owner keeps short notes for each part;
// closing it records the owner's rating (1 to 10) and a snapshot of where the plan stood, so a later look back shows what that
// meeting saw. A closed meeting never changes, in the store and again in a database trigger.
//
// A meeting reads the scorecard, rocks, to-dos, issues and vision from their own stores and changes none of them: the page
// does that through their own routes. The owner's console is the only caller; no agent reaches this.

import { DateTime } from 'luxon';
import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError, isUniqueViolation } from './venture-error.js';
import { inLiveNode } from './node-tx.js';
import { words } from './vision-content.js';
import { fiscalYearOf, isQuarterStart, quarterOf, shiftQuarter, type Quarter } from './quarters.js';
import type { ScorecardStore } from './scorecard-store.js';
import type { TractionStore } from './traction-store.js';

export const MEETING_KINDS = ['weekly', 'quarterly', 'annual'] as const;
export type MeetingKind = (typeof MEETING_KINDS)[number];
/** The parts of each kind of meeting, in the order they are taken. */
export const SEGMENTS_BY_KIND: Record<MeetingKind, readonly string[]> = {
  weekly: ['checkin', 'scorecard', 'rocks', 'headlines', 'todos', 'issues', 'wrapup'],
  quarterly: ['checkin', 'review', 'health', 'vision', 'next', 'issues', 'wrapup'],
  annual: ['checkin', 'review', 'health', 'vision', 'next', 'issues', 'wrapup'],
};
export type Segment = 'checkin' | 'scorecard' | 'rocks' | 'headlines' | 'todos' | 'issues' | 'wrapup' | 'review' | 'health' | 'vision' | 'next';
/** The six parts of a business the owner rates at a planning meeting, each from 1 (weak) to 5 (strong). */
export const HEALTH_COMPONENTS = ['vision', 'people', 'data', 'issues', 'process', 'traction'] as const;
export type HealthComponent = (typeof HEALTH_COMPONENTS)[number];
export type Health = Partial<Record<HealthComponent, number>>;
export const MAX_NOTE_LENGTH = 2000;
export const RECENT_MEETINGS = 20;
const OPEN_INDEX = 'venture_meetings_open_idx';

interface ScorecardLine {
  name: string; unit: string; currency: string | null; direction: string; target: number | null; targetHigh: number | null;
  value: number | null; previous: number | null; onTrack: boolean | null;
}
interface IssueCounts { solved: string[]; raised: number; openShortTerm: number; openLongTerm: number }

export interface MeetingSnapshot {
  /** The Monday of the week the meeting was about. */
  week: string;
  scorecard: ScorecardLine[];
  rocks: { quarterStart: string; items: Array<{ title: string; owner: string; status: string; isCompanyRock: boolean; tasksDone: number; tasksTotal: number }> };
  /** To-dos due in the seven days up to the meeting: how many were done. `rate` is a whole percentage, or null when none were due. */
  todos: { done: number; total: number; rate: number | null };
  issues: IssueCounts;
}

export interface PlanningSnapshot {
  kind: 'quarterly' | 'annual';
  reviewed: Quarter;
  next: Quarter;
  /** The reviewed quarter's rocks as they ended, and whether each was carried on. */
  rocks: Array<{ title: string; owner: string; status: string; isCompanyRock: boolean; tasksDone: number; tasksTotal: number; carried: boolean }>;
  /** The next quarter's rocks as the meeting left them. */
  nextRocks: Array<{ title: string; owner: string; isCompanyRock: boolean; carried: boolean }>;
  /** A yearly meeting also reviews the year's goals and sets the next year's. */
  goals: null | {
    fiscalYear: Quarter;
    reviewed: Array<{ title: string; owner: string; status: string; targetDate: string }>;
    next: Array<{ title: string; owner: string; targetDate: string }>;
  };
  scorecard: ScorecardLine[];
  health: Record<HealthComponent, number>;
  vision: { version: number | null; adoptedAt: string | null; hasDraft: boolean };
  issues: IssueCounts;
}

export interface Meeting {
  id: string; nodeId: string; kind: MeetingKind; status: 'open' | 'closed'; heldOn: string; startedAt: string; closedAt: string | null;
  /** For a planning meeting, the first day of the quarter being reviewed. */
  quarterStart: string | null;
  notes: Partial<Record<Segment, string>>; health: Health; rating: number | null; snapshot: MeetingSnapshot | PlanningSnapshot | null;
}

interface Row {
  id: string; node_id: string; kind: MeetingKind; status: 'open' | 'closed'; held_on: string; started_at: Date; closed_at: Date | null; quarter_start: string | null;
  notes: Partial<Record<Segment, string>>; health: Health; rating: number | null; snapshot: MeetingSnapshot | PlanningSnapshot | null;
}
const COLUMNS = `id, node_id, kind, status, to_char(held_on, 'YYYY-MM-DD') AS held_on, started_at, closed_at, to_char(quarter_start, 'YYYY-MM-DD') AS quarter_start, notes, health, rating, snapshot`;
const meeting = (r: Row): Meeting => ({
  id: r.id, nodeId: r.node_id, kind: r.kind, status: r.status, heldOn: r.held_on, startedAt: r.started_at.toISOString(),
  closedAt: r.closed_at ? r.closed_at.toISOString() : null, quarterStart: r.quarter_start, notes: r.notes, health: r.health, rating: r.rating, snapshot: r.snapshot,
});

/** The meetings in progress (one of each kind at most), and the last closed ones, newest first. */
export interface MeetingList { open: Meeting[]; recent: Meeting[] }

type Queryable = Pick<DbPool, 'query'>;

export class MeetingStore {
  constructor(
    private readonly pool: DbPool,
    private readonly scorecard: Pick<ScorecardStore, 'scorecard'>,
    private readonly traction: Pick<TractionStore, 'traction'>,
    /** The instance's timezone, for a business that names none: which day it is. */
    private readonly defaultTimezone = 'UTC',
  ) {}

  async list(nodeId: string): Promise<MeetingList> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const node = await this.pool.query('SELECT 1 FROM venture_nodes WHERE id = $1', [nodeId]);
    if (node.rowCount === 0) throw new VentureError('No such business', 'not_found');
    const open = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE node_id = $1 AND status = 'open' ORDER BY started_at DESC`, [nodeId]);
    const closed = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM venture_meetings WHERE node_id = $1 AND status = 'closed' ORDER BY held_on DESC, closed_at DESC LIMIT $2`, [nodeId, RECENT_MEETINGS]);
    return { open: open.rows.map(meeting), recent: closed.rows.map(meeting) };
  }

  async get(id: string): Promise<Meeting> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE id = $1`, [id]);
    if (!rows[0]) throw new VentureError('No such meeting', 'not_found');
    return meeting(rows[0]);
  }

  /**
   * Start a meeting, held today. One of each kind can be open at a time. A planning meeting reviews a quarter: the one that
   * holds today unless the owner names another (the first day of one of the business's quarters).
   */
  async start(nodeId: string, kind: unknown = 'weekly', reviewQuarter?: unknown): Promise<Meeting> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const k = oneOfKind(kind);
    if (k === 'weekly' && reviewQuarter !== undefined && reviewQuarter !== null && reviewQuarter !== '') throw new VentureError('Only a planning meeting reviews a quarter');
    try {
      return await inLiveNode(this.pool, nodeId, async (client, node) => {
        const today = DateTime.now().setZone(node.timezone ?? this.defaultTimezone).toISODate() ?? new Date().toISOString().slice(0, 10);
        let quarter: string | null = null;
        if (k !== 'weekly') {
          if (reviewQuarter === undefined || reviewQuarter === null || reviewQuarter === '') quarter = quarterOf(today, node.fiscal_year_start_month).start;
          else if (typeof reviewQuarter === 'string' && isQuarterStart(reviewQuarter, node.fiscal_year_start_month)) quarter = reviewQuarter;
          else throw new VentureError('The quarter to review must be the first day of one of the business\'s quarters');
        }
        const made = await client.query<Row>(
          `INSERT INTO venture_meetings (node_id, kind, held_on, quarter_start) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`, [nodeId, k, today, quarter]);
        return meeting(made.rows[0]!);
      }, 'meetings');
    } catch (err) {
      if (isUniqueViolation(err, OPEN_INDEX)) throw new VentureError(`A ${k} meeting is already open`, 'conflict');
      throw err;
    }
  }

  /**
   * Save notes for some parts of an open meeting, and the health ratings given; what is not named is kept. An empty note
   * clears a part, and a null rating clears one.
   */
  async saveNotes(id: string, notes: unknown, health?: unknown): Promise<Meeting> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    if (notes !== undefined && (typeof notes !== 'object' || notes === null || Array.isArray(notes))) throw new VentureError('notes must be an object of parts and text');
    if (health !== undefined && (typeof health !== 'object' || health === null || Array.isArray(health))) throw new VentureError('health must be an object of parts and ratings');
    const nodeId = await this.nodeOf(id);
    return inLiveNode(this.pool, nodeId, async (client) => {
      const found = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE id = $1 FOR UPDATE`, [id]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such meeting', 'not_found');
      if (row.status !== 'open') throw new VentureError('That meeting is closed', 'conflict');
      const parts = SEGMENTS_BY_KIND[row.kind];
      const clean: Partial<Record<Segment, string>> = {};
      for (const [key, value] of Object.entries((notes ?? {}) as Record<string, unknown>)) {
        if (!parts.includes(key)) throw new VentureError(`notes for a ${row.kind} meeting can be kept for ${parts.join(', ')}`);
        clean[key as Segment] = words(value, `The ${key} note`, MAX_NOTE_LENGTH);
      }
      const merged: Partial<Record<Segment, string>> = { ...row.notes, ...clean };
      for (const key of Object.keys(merged) as Segment[]) if (merged[key] === '') delete merged[key];

      const ratings: Health = { ...row.health };
      for (const [key, value] of Object.entries((health ?? {}) as Record<string, unknown>)) {
        if (row.kind === 'weekly') throw new VentureError('Only a planning meeting rates the business');
        if (!(HEALTH_COMPONENTS as readonly string[]).includes(key)) throw new VentureError(`health can be rated for ${HEALTH_COMPONENTS.join(', ')}`);
        if (value === null) delete ratings[key as HealthComponent];
        else if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5) ratings[key as HealthComponent] = value;
        else throw new VentureError(`${key} must be rated from 1 to 5`);
      }
      const saved = await client.query<Row>(
        `UPDATE venture_meetings SET notes = $2::jsonb, health = $3::jsonb, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
        [id, JSON.stringify(merged), JSON.stringify(ratings)]);
      return meeting(saved.rows[0]!);
    });
  }

  /** Close the meeting with the owner's rating, recording where the plan stood. A planning meeting needs all six parts rated. */
  async close(id: string, rating: unknown): Promise<Meeting> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 10) throw new VentureError('Rate the meeting from 1 to 10');
    const nodeId = await this.nodeOf(id);
    return inLiveNode(this.pool, nodeId, async (client, node) => {
      const found = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE id = $1 FOR UPDATE`, [id]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such meeting', 'not_found');
      if (row.status !== 'open') throw new VentureError('That meeting is already closed', 'conflict');
      let snapshot: MeetingSnapshot | PlanningSnapshot;
      if (row.kind === 'weekly') {
        snapshot = await this.weeklySnapshot(client, node.id, row.held_on, row.started_at);
      } else {
        const missing = HEALTH_COMPONENTS.filter(c => row.health[c] === undefined);
        if (missing.length > 0) throw new VentureError(`Rate every part of the business before closing: ${missing.join(', ')} still to rate`);
        snapshot = await this.planningSnapshot(client, node, row);
      }
      const closed = await client.query<Row>(
        `UPDATE venture_meetings SET status = 'closed', rating = $2, snapshot = $3::jsonb, closed_at = now(), updated_at = now()
         WHERE id = $1 RETURNING ${COLUMNS}`, [id, rating, JSON.stringify(snapshot)]);
      return meeting(closed.rows[0]!);
    });
  }

  /** Throw away a meeting that was started by mistake. Only an open one: a closed meeting is a record. */
  async discard(id: string): Promise<void> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    const nodeId = await this.nodeOf(id);
    await inLiveNode(this.pool, nodeId, async (client) => {
      const gone = await client.query(`DELETE FROM venture_meetings WHERE id = $1 AND status = 'open'`, [id]);
      if (gone.rowCount === 0) throw new VentureError('Only an open meeting can be thrown away', 'conflict');
    });
  }

  // -- helpers --------------------------------------------------------------------------------------------------

  private async nodeOf(id: string): Promise<string> {
    const { rows } = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_meetings WHERE id = $1', [id]);
    if (!rows[0]) throw new VentureError('No such meeting', 'not_found');
    return rows[0].node_id;
  }

  /** This and last week's number for each live measurable, with its goal and whether it was on track. */
  private async scorecardLines(nodeId: string): Promise<{ week: string; lines: ScorecardLine[] }> {
    const card = await this.scorecard.scorecard(nodeId, 2);
    const last = card.weeks[card.weeks.length - 1]!;
    const before = card.weeks[0]!;
    return {
      week: last,
      lines: card.rows.filter(r => r.archivedAt === null).map(r => ({
        name: r.name, unit: r.unit, currency: r.currency, direction: r.direction, target: r.target, targetHigh: r.targetHigh,
        value: r.cells[last]?.value ?? null, previous: r.cells[before]?.value ?? null, onTrack: r.cells[last]?.onTrack ?? null,
      })),
    };
  }

  private async issueCounts(db: Queryable, nodeId: string, since: Date): Promise<IssueCounts> {
    const solved = await db.query<{ title: string }>(
      `SELECT title FROM venture_issues WHERE node_id = $1 AND status = 'solved' AND solved_at >= $2 ORDER BY solved_at, id`, [nodeId, since]);
    const counts = await db.query<{ raised: number; short_term: number; long_term: number }>(
      `SELECT count(*) FILTER (WHERE created_at >= $2)::int AS raised,
              count(*) FILTER (WHERE status = 'open' AND horizon = 'short_term')::int AS short_term,
              count(*) FILTER (WHERE status = 'open' AND horizon = 'long_term')::int AS long_term
       FROM venture_issues WHERE node_id = $1`, [nodeId, since]);
    const c = counts.rows[0]!;
    return { solved: solved.rows.map(s => s.title), raised: c.raised, openShortTerm: c.short_term, openLongTerm: c.long_term };
  }

  /** Where the plan stands now, for a weekly meeting's record. Reads only. */
  private async weeklySnapshot(db: Queryable, nodeId: string, heldOn: string, startedAt: Date): Promise<MeetingSnapshot> {
    const { week, lines } = await this.scorecardLines(nodeId);
    const plan = await this.traction.traction(nodeId);
    const todos = await db.query<{ done: number; total: number }>(
      `SELECT count(*) FILTER (WHERE t.status = 'done')::int AS done, count(*) FILTER (WHERE t.status <> 'cancelled')::int AS total
       FROM venture_task_links l JOIN tasks t ON t.id = l.task_id
       WHERE l.node_id = $1 AND l.kind = 'todo' AND (t.due_at AT TIME ZONE 'UTC')::date BETWEEN $2::date - 6 AND $2::date`, [nodeId, heldOn]);
    const t = todos.rows[0]!;
    return {
      week,
      scorecard: lines,
      rocks: {
        quarterStart: plan.quarter.start,
        items: plan.rocks.filter(r => r.status !== 'dropped').map((r) => {
          const mine = plan.tasks.filter(x => x.rockId === r.id && x.status !== 'cancelled');
          return { title: r.title, owner: r.owner, status: r.status, isCompanyRock: r.isCompanyRock, tasksDone: mine.filter(x => x.status === 'done').length, tasksTotal: mine.length };
        }),
      },
      todos: { done: t.done, total: t.total, rate: t.total === 0 ? null : Math.round((t.done / t.total) * 100) },
      issues: await this.issueCounts(db, nodeId, startedAt),
    };
  }

  /** Where the plan stands now, for a planning meeting's record: the quarter reviewed, the quarter set, and the vision. Reads only. */
  private async planningSnapshot(db: Queryable, node: { id: string; fiscal_year_start_month: number }, row: Row): Promise<PlanningSnapshot> {
    const fiscal = node.fiscal_year_start_month;
    const reviewedStart = row.quarter_start!;
    const reviewed = quarterOf(reviewedStart, fiscal);
    const next = shiftQuarter(reviewedStart, 1, fiscal);
    const [lookBack, lookAhead] = await Promise.all([this.traction.traction(node.id, reviewed.start), this.traction.traction(node.id, next.start)]);
    const carriedFrom = await db.query<{ carried_from_id: string }>(
      'SELECT carried_from_id FROM venture_rocks WHERE node_id = $1 AND carried_from_id IS NOT NULL', [node.id]);
    const carried = new Set(carriedFrom.rows.map(r => r.carried_from_id));
    const { lines } = await this.scorecardLines(node.id);
    const vision = await db.query<{ version: number; status: string; adopted_at: Date | null }>(
      `SELECT version, status, adopted_at FROM venture_vision_versions WHERE node_id = $1 AND status IN ('current', 'draft')`, [node.id]);
    const current = vision.rows.find(v => v.status === 'current');

    let goals: PlanningSnapshot['goals'] = null;
    if (row.kind === 'annual') {
      const year = fiscalYearOf(reviewed.start, fiscal);
      const following = fiscalYearOf(shiftQuarter(year.start, 4, fiscal).start, fiscal);
      const within = (date: string, y: Quarter) => date >= y.start && date <= y.end;
      goals = {
        fiscalYear: year,
        reviewed: lookBack.goals.filter(g => g.status !== 'dropped' && within(g.targetDate, year)).map(g => ({ title: g.title, owner: g.owner, status: g.status, targetDate: g.targetDate })),
        next: lookBack.goals.filter(g => g.status === 'open' && within(g.targetDate, following)).map(g => ({ title: g.title, owner: g.owner, targetDate: g.targetDate })),
      };
    }
    const since = new Date(row.started_at);
    return {
      kind: row.kind as 'quarterly' | 'annual',
      reviewed, next,
      rocks: lookBack.rocks.filter(r => r.status !== 'dropped').map((r) => {
        const mine = lookBack.tasks.filter(x => x.rockId === r.id && x.status !== 'cancelled');
        return { title: r.title, owner: r.owner, status: r.status, isCompanyRock: r.isCompanyRock, tasksDone: mine.filter(x => x.status === 'done').length, tasksTotal: mine.length, carried: carried.has(r.id) };
      }),
      nextRocks: lookAhead.rocks.filter(r => r.status !== 'dropped').map(r => ({ title: r.title, owner: r.owner, isCompanyRock: r.isCompanyRock, carried: r.carriedFromId !== null })),
      goals,
      scorecard: lines,
      health: Object.fromEntries(HEALTH_COMPONENTS.map(c => [c, row.health[c]!])) as Record<HealthComponent, number>,
      vision: { version: current?.version ?? null, adoptedAt: current?.adopted_at ? current.adopted_at.toISOString() : null, hasDraft: vision.rows.some(v => v.status === 'draft') },
      issues: await this.issueCounts(db, node.id, since),
    };
  }
}

function oneOfKind(v: unknown): MeetingKind {
  if (typeof v !== 'string' || !(MEETING_KINDS as readonly string[]).includes(v)) throw new VentureError(`kind must be one of ${MEETING_KINDS.join(', ')}`);
  return v as MeetingKind;
}
