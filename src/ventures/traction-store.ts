// traction-store.ts — a business's goals, its 90-day rocks, and the tasks under them (ADR-087), plus its weekly to-dos.
//
// A goal is something to achieve within the year; a rock is a priority for one quarter, often a step towards a goal. Neither
// is ever deleted: they are marked done, missed or dropped, so what a quarter held can be looked back on. Their tasks, and
// the to-dos, are ordinary Curia tasks that are worked by hand (ADR-086): the task row is made here as manual-only and tied
// to the business by a link row, in one transaction. The owner's console is the only caller; no agent reaches this.

import type { DbPool } from '../db/connection.js';
import type { TaskRepo } from '../db/task-repo.js';
import { isUuid } from '../util/uuid.js';
import { VentureError } from './venture-error.js';
import { day, words } from './vision-content.js';
import { isQuarterStart, quarterOf, shiftQuarter, type Quarter } from './quarters.js';
import { inLiveNode, type BusinessPart } from './node-tx.js';
import { DateTime } from 'luxon';

export const MAX_OPEN_GOALS = 60;
export const MAX_ROCKS_PER_QUARTER = 40;
export const MAX_TASKS_PER_PARENT = 100;
export const MAX_OPEN_TODOS = 300;
export const TODO_LOOKBACK_DAYS = 30;
export const TODO_DEFAULT_DAYS = 7;

export const PEOPLE = ['owner', 'curia'] as const;
export type Person = (typeof PEOPLE)[number];
export const GOAL_STATUSES = ['open', 'done', 'missed', 'dropped'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];
export const ROCK_STATUSES = ['on_track', 'off_track', 'done', 'not_done', 'dropped'] as const;
export type RockStatus = (typeof ROCK_STATUSES)[number];
/** What the owner may set a task to. Cancelled is final, so it is the one way a task is put away. */
export const TASK_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export type PlanTaskStatus = (typeof TASK_STATUSES)[number];

export interface Goal {
  id: string; nodeId: string; title: string; doneDefinition: string; owner: Person; targetDate: string; status: GoalStatus; position: number;
}
export interface Rock {
  id: string; nodeId: string; goalId: string | null; title: string; doneDefinition: string; owner: Person; isCompanyRock: boolean;
  quarterStart: string; dueOn: string; status: RockStatus; carriedFromId: string | null; position: number;
}
export interface PlanTask {
  taskId: string; nodeId: string; kind: 'rock_task' | 'goal_task' | 'todo'; rockId: string | null; goalId: string | null;
  /** The issue a to-do came from, if any. */
  issueId: string | null;
  title: string; description: string; owner: Person; status: string; dueOn: string | null; createdAt: string; updatedAt: string;
}
/** A rock of a business under the one being looked at, shown read-only. */
export interface BelowRock { nodeId: string; nodeName: string; rock: Rock }

export interface Traction {
  node: { id: string; name: string; fiscalYearStartMonth: number; timezone: string | null };
  quarter: Quarter;
  goals: Goal[];
  rocks: Rock[];
  /** Tasks under this quarter's rocks and under any goal. */
  tasks: PlanTask[];
  below: BelowRock[];
}

export interface GoalInput { title?: unknown; doneDefinition?: unknown; owner?: unknown; targetDate?: unknown; status?: unknown }
export interface RockInput {
  title?: unknown; doneDefinition?: unknown; owner?: unknown; isCompanyRock?: unknown; goalId?: unknown;
  quarterStart?: unknown; dueOn?: unknown; status?: unknown;
}
export interface TaskInput { title?: unknown; description?: unknown; owner?: unknown; dueOn?: unknown; status?: unknown }
export type TaskParent = { rockId: string } | { goalId: string } | { todoNodeId: string } | { issueId: string };

type Queryable = Pick<DbPool, 'query'>;

interface NodeRow { id: string; name: string; fiscal_year_start_month: number; timezone: string | null; archived_at: Date | null }
interface GoalRow { id: string; node_id: string; title: string; done_definition: string; owner: Person; target_date: string; status: GoalStatus; position: number }
interface RockRow {
  id: string; node_id: string; goal_id: string | null; title: string; done_definition: string; owner: Person; is_company_rock: boolean;
  quarter_start: string; due_on: string; status: RockStatus; carried_from_id: string | null; position: number;
}
interface TaskRowShape {
  task_id: string; node_id: string; kind: PlanTask['kind']; rock_id: string | null; goal_id: string | null; issue_id: string | null; title: string; description: string | null;
  owner: string; status: string; due_at: Date | null; created_at: Date; updated_at: Date;
}

// Dates come back from Postgres as text because the pool does not parse `date`; see the casts in each query.
const GOAL_COLUMNS = `id, node_id, title, done_definition, owner, to_char(target_date, 'YYYY-MM-DD') AS target_date, status, position`;
const ROCK_COLUMNS = `id, node_id, goal_id, title, done_definition, owner, is_company_rock, to_char(quarter_start, 'YYYY-MM-DD') AS quarter_start,
  to_char(due_on, 'YYYY-MM-DD') AS due_on, status, carried_from_id, position`;

const goal = (r: GoalRow): Goal => ({
  id: r.id, nodeId: r.node_id, title: r.title, doneDefinition: r.done_definition, owner: r.owner, targetDate: r.target_date, status: r.status, position: r.position,
});
const rock = (r: RockRow): Rock => ({
  id: r.id, nodeId: r.node_id, goalId: r.goal_id, title: r.title, doneDefinition: r.done_definition, owner: r.owner, isCompanyRock: r.is_company_rock,
  quarterStart: r.quarter_start, dueOn: r.due_on, status: r.status, carriedFromId: r.carried_from_id, position: r.position,
});
const planTask = (r: TaskRowShape): PlanTask => ({
  taskId: r.task_id, nodeId: r.node_id, kind: r.kind, rockId: r.rock_id, goalId: r.goal_id, issueId: r.issue_id, title: r.title, description: r.description ?? '',
  owner: r.owner === 'curia' ? 'curia' : 'owner', status: r.status,
  // A due date is stored as noon UTC on that day, so the date read back is the one that was typed in any timezone.
  dueOn: r.due_at ? r.due_at.toISOString().slice(0, 10) : null, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

const TASK_SELECT = `
  SELECT l.task_id, l.node_id, l.kind, l.rock_id, l.goal_id, l.issue_id, t.title, t.description, t.owner, t.status, t.due_at, t.created_at, t.updated_at
  FROM venture_task_links l JOIN tasks t ON t.id = l.task_id`;

function title(v: unknown, what: string): string {
  const text = words(v, what, 200).replace(/\s+/g, ' ').trim();
  if (text === '') throw new VentureError(`Give the ${what.toLowerCase()} a title`);
  return text;
}

function person(v: unknown): Person {
  if (typeof v !== 'string' || !(PEOPLE as readonly string[]).includes(v)) throw new VentureError(`owner must be one of ${PEOPLE.join(', ')}`);
  return v as Person;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new VentureError(`${what} must be one of ${allowed.join(', ')}`);
  return v as T;
}

function required(date: unknown, label: string): string {
  const text = day(date, label);
  if (text === '') throw new VentureError(`${label} is required`);
  return text;
}

/** A task's due day as the moment stored: noon UTC, so the day survives any timezone. */
const dueMoment = (date: string): Date => new Date(`${date}T12:00:00Z`);

export class TractionStore {
  constructor(
    private readonly pool: DbPool,
    private readonly tasks: Pick<TaskRepo, 'createManualTask' | 'announceManualTask' | 'updateTask' | 'reopenTask'>,
    /** The instance's timezone, for a business that names none: which quarter is the current one. */
    private readonly defaultTimezone = 'UTC',
  ) {}

  // -- reading --------------------------------------------------------------------------------------------------

  /** A business's goals, one quarter's rocks and their tasks, and (when asked) the rocks of the businesses under it. */
  async traction(nodeId: string, quarterStart?: unknown, withBelow = false): Promise<Traction> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const node = await this.node(this.pool, nodeId);
    const fiscal = node.fiscal_year_start_month;
    let quarter: Quarter;
    if (quarterStart === undefined || quarterStart === null || quarterStart === '') {
      const zone = node.timezone ?? this.defaultTimezone;
      const today = DateTime.now().setZone(zone).toISODate();
      quarter = quarterOf(today ?? new Date().toISOString().slice(0, 10), fiscal);
    } else {
      const start = day(quarterStart, 'quarter');
      if (!isQuarterStart(start, fiscal)) throw new VentureError('quarter must be the first day of one of the business\'s quarters');
      quarter = quarterOf(start, fiscal);
    }
    const goals = await this.pool.query<GoalRow>(`SELECT ${GOAL_COLUMNS} FROM venture_goals WHERE node_id = $1 ORDER BY position, target_date, id`, [nodeId]);
    const rocks = await this.pool.query<RockRow>(
      `SELECT ${ROCK_COLUMNS} FROM venture_rocks WHERE node_id = $1 AND quarter_start = $2 ORDER BY is_company_rock DESC, position, id`, [nodeId, quarter.start]);
    const tasks = await this.pool.query<TaskRowShape>(
      `${TASK_SELECT}
       WHERE l.node_id = $1 AND (l.kind = 'goal_task' OR (l.kind = 'rock_task' AND l.rock_id = ANY($2::uuid[])))
       ORDER BY t.created_at, l.task_id`, [nodeId, rocks.rows.map(r => r.id)]);
    const below: BelowRock[] = [];
    if (withBelow) {
      const under = await this.pool.query<RockRow & { node_name: string }>(
        `WITH RECURSIVE down AS (
           SELECT id FROM venture_nodes WHERE parent_id = $1 AND archived_at IS NULL
           UNION ALL
           SELECT n.id FROM venture_nodes n JOIN down ON n.parent_id = down.id WHERE n.archived_at IS NULL
         )
         SELECT r.id, r.node_id, r.goal_id, r.title, r.done_definition, r.owner, r.is_company_rock, to_char(r.quarter_start, 'YYYY-MM-DD') AS quarter_start,
                to_char(r.due_on, 'YYYY-MM-DD') AS due_on, r.status, r.carried_from_id, r.position, n.name AS node_name
         FROM venture_rocks r JOIN down ON down.id = r.node_id JOIN venture_nodes n ON n.id = r.node_id
         WHERE r.quarter_start >= $2::date AND r.quarter_start <= $3::date
         ORDER BY n.name, r.is_company_rock DESC, r.position, r.id`, [nodeId, quarter.start, quarter.end]);
      for (const r of under.rows) below.push({ nodeId: r.node_id, nodeName: r.node_name, rock: rock(r) });
    }
    return {
      node: { id: node.id, name: node.name, fiscalYearStartMonth: fiscal, timezone: node.timezone },
      quarter, goals: goals.rows.map(goal), rocks: rocks.rows.map(rock), tasks: tasks.rows.map(planTask), below,
    };
  }

  /** The business's weekly to-dos: every open one, and those finished or put away in the last month. */
  async todos(nodeId: string): Promise<PlanTask[]> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    await this.node(this.pool, nodeId);
    const { rows } = await this.pool.query<TaskRowShape>(
      `${TASK_SELECT}
       WHERE l.node_id = $1 AND l.kind = 'todo'
         AND (t.status NOT IN ('done', 'cancelled') OR t.updated_at > now() - make_interval(days => $2))
       ORDER BY (t.status IN ('done', 'cancelled')), t.due_at NULLS LAST, t.created_at, l.task_id LIMIT 500`, [nodeId, TODO_LOOKBACK_DAYS]);
    return rows.map(planTask);
  }

  // -- goals ----------------------------------------------------------------------------------------------------

  async createGoal(nodeId: string, input: GoalInput): Promise<Goal> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const values = {
      title: title(input.title, 'Goal'), doneDefinition: words(input.doneDefinition, 'What done looks like', 1000),
      owner: person(input.owner), targetDate: required(input.targetDate, 'Target date'),
    };
    return this.inNode(nodeId, async (client) => {
      const open = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM venture_goals WHERE node_id = $1 AND status = 'open'`, [nodeId]);
      if (open.rows[0]!.n >= MAX_OPEN_GOALS) throw new VentureError(`There are already ${MAX_OPEN_GOALS} open goals`, 'conflict');
      const next = await client.query<{ p: number }>('SELECT coalesce(max(position) + 1, 0)::int AS p FROM venture_goals WHERE node_id = $1', [nodeId]);
      const made = await client.query<GoalRow>(
        `INSERT INTO venture_goals (node_id, title, done_definition, owner, target_date, position) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${GOAL_COLUMNS}`,
        [nodeId, values.title, values.doneDefinition, values.owner, values.targetDate, next.rows[0]!.p]);
      return goal(made.rows[0]!);
    }, 'goals');
  }

  async updateGoal(goalId: string, patch: GoalInput): Promise<Goal> {
    if (!isUuid(goalId)) throw new VentureError('A goal id is required');
    const found = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_goals WHERE id = $1', [goalId]);
    if (!found.rows[0]) throw new VentureError('No such goal', 'not_found');
    return this.inNode(found.rows[0].node_id, async (client) => {
      const sets: string[] = [];
      const values: unknown[] = [goalId];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (patch.title !== undefined) set('title', title(patch.title, 'Goal'));
      if (patch.doneDefinition !== undefined) set('done_definition', words(patch.doneDefinition, 'What done looks like', 1000));
      if (patch.owner !== undefined) set('owner', person(patch.owner));
      if (patch.targetDate !== undefined) set('target_date', required(patch.targetDate, 'Target date'));
      if (patch.status !== undefined) set('status', oneOf(patch.status, GOAL_STATUSES, 'status'));
      if (sets.length > 0) await client.query(`UPDATE venture_goals SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      const row = await client.query<GoalRow>(`SELECT ${GOAL_COLUMNS} FROM venture_goals WHERE id = $1`, [goalId]);
      return goal(row.rows[0]!);
    });
  }

  // -- rocks ----------------------------------------------------------------------------------------------------

  async createRock(nodeId: string, input: RockInput): Promise<Rock> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const text = { title: title(input.title, 'Rock'), doneDefinition: words(input.doneDefinition, 'What done looks like', 1000), owner: person(input.owner) };
    const company = input.isCompanyRock === undefined ? false : bool(input.isCompanyRock, 'isCompanyRock');
    const start = required(input.quarterStart, 'Quarter');
    const goalId = optionalId(input.goalId, 'goalId');
    return this.inNode(nodeId, async (client, node) => {
      const fiscal = node.fiscal_year_start_month;
      if (!isQuarterStart(start, fiscal)) throw new VentureError('quarter must be the first day of one of the business\'s quarters');
      const quarter = quarterOf(start, fiscal);
      const due = input.dueOn === undefined || input.dueOn === '' ? quarter.end : required(input.dueOn, 'Due date');
      if (due < quarter.start || due > quarter.end) throw new VentureError('The due date must fall within the quarter');
      if (goalId !== null) await this.requireOpenGoal(client, nodeId, goalId);
      const count = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM venture_rocks WHERE node_id = $1 AND quarter_start = $2', [nodeId, start]);
      if (count.rows[0]!.n >= MAX_ROCKS_PER_QUARTER) throw new VentureError(`There are already ${MAX_ROCKS_PER_QUARTER} rocks in that quarter`, 'conflict');
      const next = await client.query<{ p: number }>('SELECT coalesce(max(position) + 1, 0)::int AS p FROM venture_rocks WHERE node_id = $1 AND quarter_start = $2', [nodeId, start]);
      const made = await client.query<RockRow>(
        `INSERT INTO venture_rocks (node_id, goal_id, title, done_definition, owner, is_company_rock, quarter_start, due_on, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${ROCK_COLUMNS}`,
        [nodeId, goalId, text.title, text.doneDefinition, text.owner, company, start, due, next.rows[0]!.p]);
      return rock(made.rows[0]!);
    }, 'rocks');
  }

  /** Change a rock. Its quarter is fixed: a rock that carries on is made again in the next quarter. */
  async updateRock(rockId: string, patch: RockInput): Promise<Rock> {
    if (!isUuid(rockId)) throw new VentureError('A rock id is required');
    if (patch.quarterStart !== undefined) throw new VentureError('A rock stays in its quarter. Make a new one for the next quarter.');
    const found = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_rocks WHERE id = $1', [rockId]);
    if (!found.rows[0]) throw new VentureError('No such rock', 'not_found');
    const nodeId = found.rows[0].node_id;
    return this.inNode(nodeId, async (client) => {
      const current = await client.query<RockRow>(`SELECT ${ROCK_COLUMNS} FROM venture_rocks WHERE id = $1 FOR UPDATE`, [rockId]);
      const row = current.rows[0];
      if (!row) throw new VentureError('No such rock', 'not_found');
      const sets: string[] = [];
      const values: unknown[] = [rockId];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (patch.title !== undefined) set('title', title(patch.title, 'Rock'));
      if (patch.doneDefinition !== undefined) set('done_definition', words(patch.doneDefinition, 'What done looks like', 1000));
      if (patch.owner !== undefined) set('owner', person(patch.owner));
      if (patch.isCompanyRock !== undefined) set('is_company_rock', bool(patch.isCompanyRock, 'isCompanyRock'));
      if (patch.status !== undefined) set('status', oneOf(patch.status, ROCK_STATUSES, 'status'));
      if (patch.goalId !== undefined) {
        const goalId = optionalId(patch.goalId, 'goalId');
        if (goalId !== null && goalId !== row.goal_id) await this.requireOpenGoal(client, nodeId, goalId);
        set('goal_id', goalId);
      }
      if (patch.dueOn !== undefined) {
        const due = required(patch.dueOn, 'Due date');
        const quarter = quarterOf(row.quarter_start, (await this.node(client, nodeId)).fiscal_year_start_month);
        if (due < quarter.start || due > quarter.end) throw new VentureError('The due date must fall within the quarter');
        set('due_on', due);
      }
      if (sets.length > 0) await client.query(`UPDATE venture_rocks SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      const after = await client.query<RockRow>(`SELECT ${ROCK_COLUMNS} FROM venture_rocks WHERE id = $1`, [rockId]);
      return rock(after.rows[0]!);
    });
  }

  /**
   * Carry a rock on into the next quarter: a new rock there with the same words, owner and goal (when that goal is still
   * live), remembering which it came from, and the tasks not yet done moved across. The old rock, if it was still on or off
   * track, is marked not done. A rock is carried once, and a dropped one not at all.
   */
  async carryRock(rockId: string): Promise<{ rock: Rock; movedTasks: number }> {
    if (!isUuid(rockId)) throw new VentureError('A rock id is required');
    const found = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_rocks WHERE id = $1', [rockId]);
    if (!found.rows[0]) throw new VentureError('No such rock', 'not_found');
    return this.inNode(found.rows[0].node_id, async (client, node) => {
      const current = await client.query<RockRow & { goal_status: GoalStatus | null }>(
        `SELECT ${ROCK_COLUMNS}, (SELECT g.status FROM venture_goals g WHERE g.id = venture_rocks.goal_id) AS goal_status
         FROM venture_rocks WHERE id = $1 FOR UPDATE`, [rockId]);
      const old = current.rows[0];
      if (!old) throw new VentureError('No such rock', 'not_found');
      if (old.status === 'dropped') throw new VentureError('A dropped rock is not carried on', 'conflict');
      const already = await client.query('SELECT 1 FROM venture_rocks WHERE carried_from_id = $1 LIMIT 1', [rockId]);
      if (already.rows.length > 0) throw new VentureError('That rock was already carried on', 'conflict');
      const next = shiftQuarter(old.quarter_start, 1, node.fiscal_year_start_month);
      const count = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM venture_rocks WHERE node_id = $1 AND quarter_start = $2', [old.node_id, next.start]);
      if (count.rows[0]!.n >= MAX_ROCKS_PER_QUARTER) throw new VentureError(`There are already ${MAX_ROCKS_PER_QUARTER} rocks in the next quarter`, 'conflict');
      const position = await client.query<{ p: number }>('SELECT coalesce(max(position) + 1, 0)::int AS p FROM venture_rocks WHERE node_id = $1 AND quarter_start = $2', [old.node_id, next.start]);
      const goalId = old.goal_id !== null && old.goal_status !== null && old.goal_status !== 'dropped' ? old.goal_id : null;
      const made = await client.query<RockRow>(
        `INSERT INTO venture_rocks (node_id, goal_id, title, done_definition, owner, is_company_rock, quarter_start, due_on, carried_from_id, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${ROCK_COLUMNS}`,
        [old.node_id, goalId, old.title, old.done_definition, old.owner, old.is_company_rock, next.start, next.end, rockId, position.rows[0]!.p]);
      const created = made.rows[0]!;
      const moved = await client.query(
        `UPDATE venture_task_links l SET rock_id = $2 FROM tasks t
         WHERE l.task_id = t.id AND l.rock_id = $1 AND t.status NOT IN ('done', 'cancelled')`, [rockId, created.id]);
      if (old.status === 'on_track' || old.status === 'off_track') {
        await client.query(`UPDATE venture_rocks SET status = 'not_done', updated_at = now() WHERE id = $1`, [rockId]);
      }
      return { rock: rock(created), movedTasks: moved.rowCount ?? 0 };
    }, 'rocks');
  }

  // -- tasks and to-dos -----------------------------------------------------------------------------------------

  /** Make a task under a rock or a goal, or one of the business's to-dos (due in a week unless a day is given). */
  async createTask(parent: TaskParent, input: TaskInput): Promise<PlanTask> {
    const text = { title: title(input.title, 'Task'), description: words(input.description, 'The description', 2000), owner: person(input.owner) };
    let nodeId: string;
    let rockId: string | null = null;
    let goalId: string | null = null;
    let issueId: string | null = null;
    if ('rockId' in parent) {
      if (!isUuid(parent.rockId)) throw new VentureError('A rock id is required');
      const r = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_rocks WHERE id = $1', [parent.rockId]);
      if (!r.rows[0]) throw new VentureError('No such rock', 'not_found');
      nodeId = r.rows[0].node_id; rockId = parent.rockId;
    } else if ('goalId' in parent) {
      if (!isUuid(parent.goalId)) throw new VentureError('A goal id is required');
      const g = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_goals WHERE id = $1', [parent.goalId]);
      if (!g.rows[0]) throw new VentureError('No such goal', 'not_found');
      nodeId = g.rows[0].node_id; goalId = parent.goalId;
    } else if ('issueId' in parent) {
      if (!isUuid(parent.issueId)) throw new VentureError('An issue id is required');
      const i = await this.pool.query<{ node_id: string }>('SELECT node_id FROM venture_issues WHERE id = $1', [parent.issueId]);
      if (!i.rows[0]) throw new VentureError('No such issue', 'not_found');
      nodeId = i.rows[0].node_id; issueId = parent.issueId;
    } else {
      if (!isUuid(parent.todoNodeId)) throw new VentureError('A business id is required');
      nodeId = parent.todoNodeId;
    }
    const kind = rockId !== null ? 'rock_task' : goalId !== null ? 'goal_task' : 'todo';
    const given = input.dueOn === undefined || input.dueOn === null || input.dueOn === '' ? null : day(input.dueOn, 'Due date');

    const made = await this.inNode(nodeId, async (client, node) => {
      let dueOn = given;
      if (dueOn === null && kind === 'todo') {
        const today = DateTime.now().setZone(node.timezone ?? this.defaultTimezone);
        dueOn = today.plus({ days: TODO_DEFAULT_DAYS }).toISODate();
      }
      if (rockId !== null) await this.requireLiveRock(client, rockId);
      if (goalId !== null) await this.requireOpenGoal(client, nodeId, goalId);
      if (issueId !== null) await this.requireOpenIssue(client, nodeId, issueId);
      const limit = kind === 'todo' ? MAX_OPEN_TODOS : MAX_TASKS_PER_PARENT;
      const count = kind === 'todo'
        ? await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM venture_task_links l JOIN tasks t ON t.id = l.task_id WHERE l.node_id = $1 AND l.kind = 'todo' AND t.status NOT IN ('done','cancelled')`, [nodeId])
        : await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM venture_task_links WHERE ${rockId !== null ? 'rock_id' : 'goal_id'} = $1`, [rockId ?? goalId]);
      if (count.rows[0]!.n >= limit) throw new VentureError(`There are already ${limit} ${kind === 'todo' ? 'open to-dos' : 'tasks there'}`, 'conflict');
      const row = await this.tasks.createManualTask({
        agentId: 'coordinator', title: text.title, ...(text.description !== '' ? { description: text.description } : {}),
        owner: text.owner === 'curia' ? 'curia' : 'ceo', ...(dueOn ? { dueAt: dueMoment(dueOn) } : {}), createdBy: 'owner-console',
      }, client);
      await client.query(`INSERT INTO venture_task_links (task_id, node_id, kind, rock_id, goal_id, issue_id) VALUES ($1, $2, $3, $4, $5, $6)`, [row.id, nodeId, kind, rockId, goalId, issueId]);
      return row;
    });
    await this.tasks.announceManualTask(made);
    return this.planTask(made.id);
  }

  /**
   * Change a task: its words, owner or day, or finish, reopen or put it away. A finished task can only be reopened, and a
   * cancelled one is final.
   */
  async updateTask(taskId: string, patch: TaskInput): Promise<PlanTask> {
    if (!isUuid(taskId)) throw new VentureError('A task id is required');
    const current = await this.planTask(taskId);
    const status = patch.status === undefined ? undefined : oneOf(patch.status, TASK_STATUSES, 'status');
    const finished = current.status === 'done' || current.status === 'cancelled';
    if (finished) {
      if (current.status === 'cancelled') throw new VentureError('That task was put away for good', 'conflict');
      const onlyReopen = status === 'open' && Object.keys(patch).every(k => k === 'status');
      if (!onlyReopen) throw new VentureError('That task is done. Reopen it to change it.', 'conflict');
      await this.tasks.reopenTask(taskId, 'Reopened by the owner', 'owner-console');
      return this.planTask(taskId);
    }
    if (patch.title !== undefined || patch.description !== undefined) {
      const sets: string[] = [];
      const values: unknown[] = [taskId];
      if (patch.title !== undefined) { values.push(title(patch.title, 'Task')); sets.push(`title = $${values.length}`); }
      if (patch.description !== undefined) {
        const text = words(patch.description, 'The description', 2000);
        values.push(text === '' ? null : text); sets.push(`description = $${values.length}`);
      }
      await this.pool.query(`UPDATE tasks SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND manual_only`, values);
    }
    const updates: { owner?: string; dueAt?: Date | null; status?: string } = {};
    if (patch.owner !== undefined) updates.owner = person(patch.owner) === 'curia' ? 'curia' : 'ceo';
    if (patch.dueOn !== undefined) updates.dueAt = patch.dueOn === null || patch.dueOn === '' ? null : dueMoment(required(patch.dueOn, 'Due date'));
    if (status !== undefined && status !== current.status) updates.status = status;
    if (Object.keys(updates).length > 0) await this.tasks.updateTask(taskId, updates, 'owner-console');
    return this.planTask(taskId);
  }

  private async planTask(taskId: string): Promise<PlanTask> {
    const { rows } = await this.pool.query<TaskRowShape>(`${TASK_SELECT} WHERE l.task_id = $1`, [taskId]);
    if (!rows[0]) throw new VentureError('No such task', 'not_found');
    return planTask(rows[0]);
  }

  // -- helpers --------------------------------------------------------------------------------------------------

  private async node(db: Queryable, nodeId: string): Promise<NodeRow> {
    const { rows } = await db.query<NodeRow>('SELECT id, name, fiscal_year_start_month, timezone, archived_at FROM venture_nodes WHERE id = $1', [nodeId]);
    if (!rows[0]) throw new VentureError('No such business', 'not_found');
    return rows[0];
  }

  private async requireOpenGoal(db: Queryable, nodeId: string, goalId: string): Promise<void> {
    const { rows } = await db.query<{ status: GoalStatus }>('SELECT status FROM venture_goals WHERE id = $1 AND node_id = $2', [goalId, nodeId]);
    if (!rows[0]) throw new VentureError('No such goal in this business', 'not_found');
    if (rows[0].status === 'dropped') throw new VentureError('That goal was dropped', 'conflict');
  }

  private async requireOpenIssue(db: Queryable, nodeId: string, issueId: string): Promise<void> {
    const { rows } = await db.query<{ status: string }>('SELECT status FROM venture_issues WHERE id = $1 AND node_id = $2', [issueId, nodeId]);
    if (!rows[0]) throw new VentureError('No such issue in this business', 'not_found');
    if (rows[0].status !== 'open') throw new VentureError('That issue is not open', 'conflict');
  }

  private async requireLiveRock(db: Queryable, rockId: string): Promise<void> {
    const { rows } = await db.query<{ status: RockStatus }>('SELECT status FROM venture_rocks WHERE id = $1', [rockId]);
    if (!rows[0]) throw new VentureError('No such rock', 'not_found');
    if (rows[0].status === 'dropped') throw new VentureError('That rock was dropped', 'conflict');
  }

  /** Run a change in a transaction that holds the business's row, so changes to one business queue up and none lands on an archived one. */
  private inNode<T>(nodeId: string, work: (client: Queryable, node: NodeRow) => Promise<T>, part?: BusinessPart): Promise<T> {
    return inLiveNode(this.pool, nodeId, work, part);
  }
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new VentureError(`${what} must be true or false`);
  return v;
}

function optionalId(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (!isUuid(v)) throw new VentureError(`${what} is not an id`);
  return v;
}
