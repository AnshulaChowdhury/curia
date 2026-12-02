// meeting-store.ts — a business's weekly meeting (ADR-090). The meeting walks the plan in a fixed order: check-in, scorecard,
// rocks, headlines, to-dos, issues, wrap-up. While it is open the owner keeps short notes for each part; closing it records the
// owner's rating (1 to 10) and a snapshot of where the plan stood, so a later look back shows what that meeting saw. A closed
// meeting never changes, in the store and again in a database trigger.
//
// The meeting reads the scorecard, rocks, to-dos and issues from their own stores and changes none of them: the page does
// that through their own routes. The owner's console is the only caller; no agent reaches this.

import { DateTime } from 'luxon';
import type { DbPool } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { VentureError, isUniqueViolation } from './venture-error.js';
import { inLiveNode } from './node-tx.js';
import { words } from './vision-content.js';
import type { ScorecardStore } from './scorecard-store.js';
import type { TractionStore } from './traction-store.js';

export const MEETING_KINDS = ['weekly'] as const;
export type MeetingKind = (typeof MEETING_KINDS)[number];
/** The parts of a weekly meeting, in the order they are taken. */
export const SEGMENTS = ['checkin', 'scorecard', 'rocks', 'headlines', 'todos', 'issues', 'wrapup'] as const;
export type Segment = (typeof SEGMENTS)[number];
export const MAX_NOTE_LENGTH = 2000;
export const RECENT_MEETINGS = 20;
const OPEN_INDEX = 'venture_meetings_open_idx';

export interface MeetingSnapshot {
  /** The Monday of the week the meeting was about. */
  week: string;
  scorecard: Array<{
    name: string; unit: string; currency: string | null; direction: string; target: number | null; targetHigh: number | null;
    value: number | null; previous: number | null; onTrack: boolean | null;
  }>;
  rocks: { quarterStart: string; items: Array<{ title: string; owner: string; status: string; isCompanyRock: boolean; tasksDone: number; tasksTotal: number }> };
  /** To-dos due in the seven days up to the meeting: how many were done. `rate` is a whole percentage, or null when none were due. */
  todos: { done: number; total: number; rate: number | null };
  issues: { solved: string[]; raised: number; openShortTerm: number; openLongTerm: number };
}

export interface Meeting {
  id: string; nodeId: string; kind: MeetingKind; status: 'open' | 'closed'; heldOn: string; startedAt: string; closedAt: string | null;
  notes: Partial<Record<Segment, string>>; rating: number | null; snapshot: MeetingSnapshot | null;
}

interface Row {
  id: string; node_id: string; kind: MeetingKind; status: 'open' | 'closed'; held_on: string; started_at: Date; closed_at: Date | null;
  notes: Partial<Record<Segment, string>>; rating: number | null; snapshot: MeetingSnapshot | null;
}
const COLUMNS = `id, node_id, kind, status, to_char(held_on, 'YYYY-MM-DD') AS held_on, started_at, closed_at, notes, rating, snapshot`;
const meeting = (r: Row): Meeting => ({
  id: r.id, nodeId: r.node_id, kind: r.kind, status: r.status, heldOn: r.held_on, startedAt: r.started_at.toISOString(),
  closedAt: r.closed_at ? r.closed_at.toISOString() : null, notes: r.notes, rating: r.rating, snapshot: r.snapshot,
});

export interface MeetingList { open: Meeting | null; recent: Meeting[] }

export class MeetingStore {
  constructor(
    private readonly pool: DbPool,
    private readonly scorecard: Pick<ScorecardStore, 'scorecard'>,
    private readonly traction: Pick<TractionStore, 'traction'>,
    /** The instance's timezone, for a business that names none: which day it is. */
    private readonly defaultTimezone = 'UTC',
  ) {}

  /** The meeting in progress, if any, and the last closed ones, newest first. */
  async list(nodeId: string, kind: unknown = 'weekly'): Promise<MeetingList> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const k = oneOfKind(kind);
    const node = await this.pool.query('SELECT 1 FROM venture_nodes WHERE id = $1', [nodeId]);
    if (node.rowCount === 0) throw new VentureError('No such business', 'not_found');
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM venture_meetings WHERE node_id = $1 AND kind = $2
       ORDER BY (status = 'open') DESC, held_on DESC, started_at DESC LIMIT $3`, [nodeId, k, RECENT_MEETINGS + 1]);
    const all = rows.map(meeting);
    const open = all.find(m => m.status === 'open') ?? null;
    return { open, recent: all.filter(m => m.status === 'closed').slice(0, RECENT_MEETINGS) };
  }

  async get(id: string): Promise<Meeting> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE id = $1`, [id]);
    if (!rows[0]) throw new VentureError('No such meeting', 'not_found');
    return meeting(rows[0]);
  }

  /** Start the business's weekly meeting, held today. One can be open at a time. */
  async start(nodeId: string, kind: unknown = 'weekly'): Promise<Meeting> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const k = oneOfKind(kind);
    try {
      return await inLiveNode(this.pool, nodeId, async (client, node) => {
        const today = DateTime.now().setZone(node.timezone ?? this.defaultTimezone).toISODate() ?? new Date().toISOString().slice(0, 10);
        const made = await client.query<Row>(
          `INSERT INTO venture_meetings (node_id, kind, held_on) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`, [nodeId, k, today]);
        return meeting(made.rows[0]!);
      });
    } catch (err) {
      if (isUniqueViolation(err, OPEN_INDEX)) throw new VentureError('A meeting is already open', 'conflict');
      throw err;
    }
  }

  /** Save the notes for some parts of an open meeting; parts not named keep what they had. An empty note clears a part. */
  async saveNotes(id: string, notes: unknown): Promise<Meeting> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    if (typeof notes !== 'object' || notes === null || Array.isArray(notes)) throw new VentureError('notes must be an object of parts and text');
    const clean: Partial<Record<Segment, string>> = {};
    for (const [key, value] of Object.entries(notes)) {
      if (!(SEGMENTS as readonly string[]).includes(key)) throw new VentureError(`notes can be kept for ${SEGMENTS.join(', ')}`);
      clean[key as Segment] = words(value, `The ${key} note`, MAX_NOTE_LENGTH);
    }
    const nodeId = await this.nodeOf(id);
    return inLiveNode(this.pool, nodeId, async (client) => {
      const found = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE id = $1 FOR UPDATE`, [id]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such meeting', 'not_found');
      if (row.status !== 'open') throw new VentureError('That meeting is closed', 'conflict');
      const merged: Partial<Record<Segment, string>> = { ...row.notes, ...clean };
      for (const key of SEGMENTS) if (merged[key] === '') delete merged[key];
      const saved = await client.query<Row>(`UPDATE venture_meetings SET notes = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, [id, JSON.stringify(merged)]);
      return meeting(saved.rows[0]!);
    });
  }

  /** Close the meeting with the owner's rating, recording where the plan stood. */
  async close(id: string, rating: unknown): Promise<Meeting> {
    if (!isUuid(id)) throw new VentureError('A meeting id is required');
    if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 10) throw new VentureError('Rate the meeting from 1 to 10');
    const nodeId = await this.nodeOf(id);
    return inLiveNode(this.pool, nodeId, async (client, node) => {
      const found = await client.query<Row>(`SELECT ${COLUMNS} FROM venture_meetings WHERE id = $1 FOR UPDATE`, [id]);
      const row = found.rows[0];
      if (!row) throw new VentureError('No such meeting', 'not_found');
      if (row.status !== 'open') throw new VentureError('That meeting is already closed', 'conflict');
      const snapshot = await this.snapshot(client, node.id, row.held_on, row.started_at);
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

  /** Where the plan stands now, for the record. Reads only. */
  private async snapshot(db: Pick<DbPool, 'query'>, nodeId: string, heldOn: string, startedAt: Date): Promise<MeetingSnapshot> {
    const card = await this.scorecard.scorecard(nodeId, 2);
    const last = card.weeks[card.weeks.length - 1]!;
    const before = card.weeks[0]!;
    const plan = await this.traction.traction(nodeId);

    const todos = await db.query<{ done: number; total: number }>(
      `SELECT count(*) FILTER (WHERE t.status = 'done')::int AS done, count(*) FILTER (WHERE t.status <> 'cancelled')::int AS total
       FROM venture_task_links l JOIN tasks t ON t.id = l.task_id
       WHERE l.node_id = $1 AND l.kind = 'todo' AND (t.due_at AT TIME ZONE 'UTC')::date BETWEEN $2::date - 6 AND $2::date`, [nodeId, heldOn]);
    const solved = await db.query<{ title: string }>(
      `SELECT title FROM venture_issues WHERE node_id = $1 AND status = 'solved' AND solved_at >= $2 ORDER BY solved_at, id`, [nodeId, startedAt]);
    const counts = await db.query<{ raised: number; short_term: number; long_term: number }>(
      `SELECT count(*) FILTER (WHERE created_at >= $2)::int AS raised,
              count(*) FILTER (WHERE status = 'open' AND horizon = 'short_term')::int AS short_term,
              count(*) FILTER (WHERE status = 'open' AND horizon = 'long_term')::int AS long_term
       FROM venture_issues WHERE node_id = $1`, [nodeId, startedAt]);
    const t = todos.rows[0]!;
    const c = counts.rows[0]!;
    return {
      week: last,
      scorecard: card.rows.filter(r => r.archivedAt === null).map(r => ({
        name: r.name, unit: r.unit, currency: r.currency, direction: r.direction, target: r.target, targetHigh: r.targetHigh,
        value: r.cells[last]?.value ?? null, previous: r.cells[before]?.value ?? null, onTrack: r.cells[last]?.onTrack ?? null,
      })),
      rocks: {
        quarterStart: plan.quarter.start,
        items: plan.rocks.filter(r => r.status !== 'dropped').map((r) => {
          const mine = plan.tasks.filter(x => x.rockId === r.id && x.status !== 'cancelled');
          return { title: r.title, owner: r.owner, status: r.status, isCompanyRock: r.isCompanyRock, tasksDone: mine.filter(x => x.status === 'done').length, tasksTotal: mine.length };
        }),
      },
      todos: { done: t.done, total: t.total, rate: t.total === 0 ? null : Math.round((t.done / t.total) * 100) },
      issues: { solved: solved.rows.map(s => s.title), raised: c.raised, openShortTerm: c.short_term, openLongTerm: c.long_term },
    };
  }
}

function oneOfKind(v: unknown): MeetingKind {
  if (typeof v !== 'string' || !(MEETING_KINDS as readonly string[]).includes(v)) throw new VentureError(`kind must be one of ${MEETING_KINDS.join(', ')}`);
  return v as MeetingKind;
}
