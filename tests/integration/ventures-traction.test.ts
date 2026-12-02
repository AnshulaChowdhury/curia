// Goals, rocks, their tasks and the weekly to-dos against real Postgres (ADR-087). Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger: Logger = pino({ level: 'silent' });
const Q = '2031-04-01'; // a quarter far from any real data, for a calendar-year business

describeIf('projects: goals, rocks, tasks and to-dos', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let traction: TractionStore;
  let taskRepo: TaskRepo;

  const wipe = async () => {
    // The tasks go first (their links go with them); then the businesses, leaves before parents.
    await pool.query(`DELETE FROM tasks WHERE title LIKE 'N-%'`);
    await pool.query(`DELETE FROM tasks WHERE id IN (SELECT l.task_id FROM venture_task_links l JOIN venture_nodes n ON n.id = l.node_id WHERE n.name LIKE 'N-%')`);
    for (let pass = 0; pass < 5; pass += 1) {
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'N-%' AND id NOT IN (SELECT parent_id FROM venture_nodes WHERE parent_id IS NOT NULL)`);
    }
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    const bus = new EventBus(logger);
    taskRepo = new TaskRepo(pool, bus, logger, 'UTC');
    nodes = new NodeStore(pool);
    traction = new TractionStore(pool, taskRepo, 'UTC');
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const biz = (name: string, extra: Record<string, unknown> = {}) => nodes.create({ name: `N-${name}`, ...extra });
  const goal = (nodeId: string, t = 'Grow') => traction.createGoal(nodeId, { title: t, owner: 'owner', targetDate: '2031-12-31' });
  const rock = (nodeId: string, t = 'Launch', extra: Record<string, unknown> = {}) => traction.createRock(nodeId, { title: t, owner: 'owner', quarterStart: Q, ...extra });
  const jobsFor = async (taskId: string) => (await pool.query('SELECT 1 FROM scheduled_jobs WHERE task_id = $1', [taskId])).rowCount;

  describe('goals', () => {
    it('are made, changed and dropped, never deleted', async () => {
      const b = await biz('Goals');
      const g = await traction.createGoal(b.id, { title: '  Reach   profit ', doneDefinition: 'Two quarters in a row', owner: 'curia', targetDate: '2031-12-31' });
      expect(g).toMatchObject({ title: 'Reach profit', owner: 'curia', targetDate: '2031-12-31', status: 'open', position: 0 });
      const changed = await traction.updateGoal(g.id, { title: 'Reach profit by December', status: 'dropped' });
      expect(changed).toMatchObject({ title: 'Reach profit by December', status: 'dropped' });
      expect((await traction.traction(b.id, Q)).goals.map(x => x.status)).toEqual(['dropped']);
    });

    it('refuse a missing title, a wrong owner or date, a status that is not one, and a goal that does not exist', async () => {
      const b = await biz('Goals');
      await expect(traction.createGoal(b.id, { title: '  ', owner: 'owner', targetDate: '2031-12-31' })).rejects.toThrow('Give the goal a title');
      await expect(traction.createGoal(b.id, { title: 'x', owner: 'nobody', targetDate: '2031-12-31' })).rejects.toThrow('owner must be');
      await expect(traction.createGoal(b.id, { title: 'x', owner: 'owner' })).rejects.toThrow('Target date is required');
      await expect(traction.createGoal(b.id, { title: 'x', owner: 'owner', targetDate: '2031-02-30' })).rejects.toThrow('YYYY-MM-DD');
      const g = await goal(b.id);
      await expect(traction.updateGoal(g.id, { status: 'finished' })).rejects.toThrow('status must be');
      await expect(traction.updateGoal('11111111-1111-4111-8111-111111111111', { title: 'x' })).rejects.toMatchObject({ kind: 'not_found' });
    });
  });

  describe('rocks', () => {
    it('belong to a quarter, default to its last day, and come out company rocks first', async () => {
      const b = await biz('Rocks');
      const g = await goal(b.id);
      const mine = await rock(b.id, 'Hire', { goalId: g.id });
      const company = await rock(b.id, 'Ship it', { isCompanyRock: true, dueOn: '2031-05-15' });
      expect(mine).toMatchObject({ quarterStart: Q, dueOn: '2031-06-30', goalId: g.id, isCompanyRock: false, status: 'on_track' });
      expect(company.dueOn).toBe('2031-05-15');
      const view = await traction.traction(b.id, Q);
      expect(view.quarter).toEqual({ start: Q, end: '2031-06-30' });
      expect(view.rocks.map(r => r.title)).toEqual(['Ship it', 'Hire']);
      expect((await traction.traction(b.id, '2031-07-01')).rocks).toEqual([]);
    });

    it('follow the business\'s fiscal year: only its own quarter starts are accepted', async () => {
      const b = await biz('Fiscal', { fiscalYearStartMonth: 11 });
      await expect(rock(b.id, 'x', { quarterStart: '2031-04-01' })).rejects.toThrow('first day of one of the business');
      expect((await rock(b.id, 'x', { quarterStart: '2031-02-01' })).dueOn).toBe('2031-04-30');
      await expect(traction.traction(b.id, '2031-01-01')).rejects.toThrow('first day of one of the business');
    });

    it('refuse a due date outside the quarter, another business\'s goal, a dropped goal, and a change of quarter', async () => {
      const a = await biz('A');
      const other = await biz('B');
      const mine = await goal(a.id);
      const theirs = await goal(other.id);
      await expect(rock(a.id, 'x', { dueOn: '2031-07-01' })).rejects.toThrow('within the quarter');
      await expect(rock(a.id, 'x', { dueOn: '2031-03-31' })).rejects.toThrow('within the quarter');
      await expect(rock(a.id, 'x', { goalId: theirs.id })).rejects.toMatchObject({ kind: 'not_found' });
      await traction.updateGoal(mine.id, { status: 'dropped' });
      await expect(rock(a.id, 'x', { goalId: mine.id })).rejects.toMatchObject({ kind: 'conflict' });
      const r = await rock(a.id);
      await expect(traction.updateRock(r.id, { quarterStart: '2031-07-01' })).rejects.toThrow('stays in its quarter');
      await expect(traction.updateRock(r.id, { dueOn: '2031-09-01' })).rejects.toThrow('within the quarter');
      await expect(traction.updateRock(r.id, { goalId: theirs.id })).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('change, move between goals, and are marked done or dropped but never deleted', async () => {
      const b = await biz('Rocks');
      const g = await goal(b.id);
      const r = await rock(b.id);
      const moved = await traction.updateRock(r.id, { goalId: g.id, status: 'off_track', title: 'Launch v2', isCompanyRock: true });
      expect(moved).toMatchObject({ goalId: g.id, status: 'off_track', title: 'Launch v2', isCompanyRock: true });
      expect((await traction.updateRock(r.id, { goalId: null })).goalId).toBeNull();
      expect((await traction.updateRock(r.id, { status: 'done' })).status).toBe('done');
      await expect(traction.updateRock(r.id, { isCompanyRock: 'yes' })).rejects.toThrow('true or false');
    });

    it('are capped per quarter', async () => {
      const b = await biz('Many');
      for (let i = 0; i < 40; i += 1) await rock(b.id, `r${i}`);
      await expect(rock(b.id, 'one too many')).rejects.toMatchObject({ kind: 'conflict' });
      await traction.createRock(b.id, { title: 'next quarter', owner: 'owner', quarterStart: '2031-07-01' });
    });
  });

  describe('carrying a rock on', () => {
    it('makes the same rock in the next quarter, moves its unfinished tasks across, and marks the old one not done', async () => {
      const b = await biz('Carry');
      const g = await goal(b.id);
      const r = await rock(b.id, 'Hire', { goalId: g.id, isCompanyRock: true, doneDefinition: 'Offer accepted' });
      const open = await traction.createTask({ rockId: r.id }, { title: 'Post the job', owner: 'owner' });
      const doing = await traction.createTask({ rockId: r.id }, { title: 'Interview', owner: 'curia' });
      const finished = await traction.createTask({ rockId: r.id }, { title: 'Write the brief', owner: 'owner' });
      await traction.updateTask(doing.taskId, { status: 'in_progress' });
      await traction.updateTask(finished.taskId, { status: 'done' });
      const { rock: next, movedTasks } = await traction.carryRock(r.id);
      expect(next).toMatchObject({ title: 'Hire', goalId: g.id, isCompanyRock: true, doneDefinition: 'Offer accepted', owner: 'owner', quarterStart: '2031-07-01', dueOn: '2031-09-30', status: 'on_track', carriedFromId: r.id });
      expect(movedTasks).toBe(2);
      const there = (await traction.traction(b.id, '2031-07-01')).tasks.map(t => t.title).sort();
      expect(there).toEqual(['Interview', 'Post the job']);
      const here = await traction.traction(b.id, Q);
      expect(here.tasks.map(t => t.title)).toEqual(['Write the brief']);
      expect(here.rocks[0]).toMatchObject({ id: r.id, status: 'not_done' });
      expect(open.taskId).not.toBe(doing.taskId);
    });

    it('leaves a finished rock finished, drops a goal that was dropped, and follows the fiscal year', async () => {
      const b = await biz('Carry');
      const g = await goal(b.id);
      const r = await rock(b.id, 'Ship', { goalId: g.id });
      await traction.updateRock(r.id, { status: 'done' });
      await traction.updateGoal(g.id, { status: 'dropped' });
      const { rock: next } = await traction.carryRock(r.id);
      expect(next.goalId).toBeNull();
      expect((await traction.traction(b.id, Q)).rocks[0]!.status).toBe('done');
      const f = await biz('Fiscal', { fiscalYearStartMonth: 11 });
      const fr = await traction.createRock(f.id, { title: 'x', owner: 'owner', quarterStart: '2031-02-01' });
      expect((await traction.carryRock(fr.id)).rock).toMatchObject({ quarterStart: '2031-05-01', dueOn: '2031-07-31' });
    });

    it('is refused a second time, for a dropped rock, an unknown one, a full next quarter, and an archived business', async () => {
      const b = await biz('Carry');
      const r = await rock(b.id);
      await traction.carryRock(r.id);
      await expect(traction.carryRock(r.id)).rejects.toMatchObject({ kind: 'conflict' });
      const dropped = await rock(b.id, 'Dropped');
      await traction.updateRock(dropped.id, { status: 'dropped' });
      await expect(traction.carryRock(dropped.id)).rejects.toThrow('dropped rock is not carried on');
      await expect(traction.carryRock('11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ kind: 'not_found' });
      const full = await biz('Full');
      const fr = await rock(full.id, 'One');
      for (let i = 0; i < 40; i += 1) await traction.createRock(full.id, { title: `n${i}`, owner: 'owner', quarterStart: '2031-07-01' });
      await expect(traction.carryRock(fr.id)).rejects.toMatchObject({ kind: 'conflict' });
      const gone = await biz('Gone');
      const gr = await rock(gone.id);
      await nodes.archive(gone.id);
      await expect(traction.carryRock(gr.id)).rejects.toThrow('Restore the business');
    });
  });

  describe('tasks under a rock or a goal', () => {
    it('are manual-only tasks tied to the business, for the owner or for Curia, and nothing wakes them', async () => {
      const b = await biz('Tasks');
      const g = await goal(b.id);
      const r = await rock(b.id);
      const mine = await traction.createTask({ rockId: r.id }, { title: 'Write the brief', owner: 'owner', dueOn: '2031-05-01', description: 'One page' });
      const hers = await traction.createTask({ rockId: r.id }, { title: 'Collect the numbers', owner: 'curia' });
      const forGoal = await traction.createTask({ goalId: g.id }, { title: 'Review in June', owner: 'owner' });
      expect(mine).toMatchObject({ kind: 'rock_task', rockId: r.id, goalId: null, owner: 'owner', status: 'open', dueOn: '2031-05-01', description: 'One page' });
      expect(hers.owner).toBe('curia');
      expect(forGoal).toMatchObject({ kind: 'goal_task', goalId: g.id, rockId: null });
      for (const t of [mine, hers, forGoal]) {
        const row = await taskRepo.getTask(t.taskId);
        expect(row).toMatchObject({ manualOnly: true, source: 'ceo', parentTaskId: null });
        expect(await jobsFor(t.taskId)).toBe(0);
      }
      expect((await taskRepo.getTask(hers.taskId))?.owner).toBe('curia');
      expect((await taskRepo.getTask(mine.taskId))?.owner).toBe('ceo');
      const view = await traction.traction(b.id, Q);
      expect(view.tasks.map(t => t.title).sort()).toEqual(['Collect the numbers', 'Review in June', 'Write the brief']);
      // Another quarter's view leaves a rock's tasks out but keeps the goal's.
      expect((await traction.traction(b.id, '2031-07-01')).tasks.map(t => t.title)).toEqual(['Review in June']);
    });

    it('can be changed, finished, reopened and put away, and a finished one is changed only by reopening', async () => {
      const b = await biz('Tasks');
      const r = await rock(b.id);
      const t = await traction.createTask({ rockId: r.id }, { title: 'Draft', owner: 'owner' });
      expect(await traction.updateTask(t.taskId, { title: 'Draft the brief', description: 'Short', owner: 'curia', dueOn: '2031-06-01' }))
        .toMatchObject({ title: 'Draft the brief', description: 'Short', owner: 'curia', dueOn: '2031-06-01' });
      expect((await traction.updateTask(t.taskId, { dueOn: null })).dueOn).toBeNull();
      expect((await traction.updateTask(t.taskId, { status: 'in_progress' })).status).toBe('in_progress');
      expect((await traction.updateTask(t.taskId, { status: 'done' })).status).toBe('done');
      await expect(traction.updateTask(t.taskId, { title: 'Too late' })).rejects.toMatchObject({ kind: 'conflict' });
      expect((await traction.updateTask(t.taskId, { status: 'open' })).status).toBe('open');
      expect(await jobsFor(t.taskId)).toBe(0);
      expect((await traction.updateTask(t.taskId, { status: 'cancelled' })).status).toBe('cancelled');
      await expect(traction.updateTask(t.taskId, { status: 'open' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(traction.updateTask(t.taskId, { status: 'blocked' })).rejects.toThrow('status must be');
    });

    it('cannot go under another business\'s rock, a dropped rock or goal, or an archived business', async () => {
      const a = await biz('A');
      const b = await biz('B');
      const r = await rock(a.id);
      await traction.updateRock(r.id, { status: 'dropped' });
      await expect(traction.createTask({ rockId: r.id }, { title: 'x', owner: 'owner' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(traction.createTask({ rockId: '11111111-1111-4111-8111-111111111111' }, { title: 'x', owner: 'owner' })).rejects.toMatchObject({ kind: 'not_found' });
      await expect(traction.createTask({ rockId: r.id }, { title: '', owner: 'owner' })).rejects.toThrow('Give the task a title');
      const live = await rock(b.id, 'Live');
      await nodes.archive(b.id);
      await expect(traction.createTask({ rockId: live.id }, { title: 'x', owner: 'owner' })).rejects.toThrow('Restore the business');
      await expect(rock(b.id, 'y')).rejects.toThrow('Restore the business');
    });

    it('are capped per rock', async () => {
      const b = await biz('Busy');
      const r = await rock(b.id);
      for (let i = 0; i < 100; i += 1) await traction.createTask({ rockId: r.id }, { title: `t${i}`, owner: 'owner' });
      await expect(traction.createTask({ rockId: r.id }, { title: 'one more', owner: 'owner' })).rejects.toMatchObject({ kind: 'conflict' });
    });
  });

  describe('to-dos', () => {
    it('are due in a week unless a day is given, list open ones first, and keep finished ones for a month', async () => {
      const b = await biz('Todos');
      const a = await traction.createTask({ todoNodeId: b.id }, { title: 'Call the bank', owner: 'owner' });
      const c = await traction.createTask({ todoNodeId: b.id }, { title: 'Order stock', owner: 'curia', dueOn: '2031-01-02' });
      const inAWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      expect(Math.abs(Date.parse(a.dueOn!) - Date.parse(inAWeek))).toBeLessThanOrEqual(86_400_000);
      expect(c).toMatchObject({ kind: 'todo', rockId: null, goalId: null, dueOn: '2031-01-02' });
      await traction.updateTask(a.taskId, { status: 'done' });
      const list = await traction.todos(b.id);
      expect(list.map(t => [t.title, t.status])).toEqual([['Order stock', 'open'], ['Call the bank', 'done']]);
      // A to-do finished long ago is no longer listed.
      await pool.query(`UPDATE tasks SET updated_at = now() - interval '60 days' WHERE id = $1`, [a.taskId]);
      expect((await traction.todos(b.id)).map(t => t.title)).toEqual(['Order stock']);
      expect((await traction.traction(b.id, Q)).tasks).toEqual([]);
    });
  });

  describe('the businesses under one', () => {
    it('show their rocks read-only to the business above, and not archived ones', async () => {
      const company = await biz('Holdings', { kind: 'company' });
      const shop = await biz('Shop', { parentId: company.id });
      const lab = await biz('Lab', { parentId: company.id });
      await rock(shop.id, 'Open the shop');
      await rock(lab.id, 'Hire a chemist');
      await nodes.archive(lab.id);
      const view = await traction.traction(company.id, Q, true);
      expect(view.below.map(b => [b.nodeName, b.rock.title])).toEqual([['N-Shop', 'Open the shop']]);
      expect((await traction.traction(company.id, Q)).below).toEqual([]);
    });
  });

  describe('the database', () => {
    it('refuses a task that Curia could run to be tied to a plan, and keeps a rock\'s goal in its own business', async () => {
      const a = await biz('A');
      const b = await biz('B');
      const r = await rock(a.id);
      const ordinary = await taskRepo.createTask({ agentId: 'coordinator', title: 'N-ordinary task' });
      await expect(pool.query(`INSERT INTO venture_task_links (task_id, node_id, kind, rock_id) VALUES ($1, $2, 'rock_task', $3)`, [ordinary.id, a.id, r.id]))
        .rejects.toMatchObject({ constraint: 'venture_task_links_manual_only' });
      await pool.query('DELETE FROM tasks WHERE id = $1', [ordinary.id]);
      const theirs = await goal(b.id);
      await expect(pool.query('UPDATE venture_rocks SET goal_id = $2 WHERE id = $1', [r.id, theirs.id])).rejects.toMatchObject({ code: '23503' });
    });

    it('drops a task\'s link when the task is deleted, and the plan with its business', async () => {
      const a = await biz('A');
      const r = await rock(a.id);
      const t = await traction.createTask({ rockId: r.id }, { title: 'Brief', owner: 'owner' });
      await pool.query('DELETE FROM tasks WHERE id = $1', [t.taskId]);
      expect((await traction.traction(a.id, Q)).tasks).toEqual([]);
      await pool.query('DELETE FROM venture_nodes WHERE id = $1', [a.id]);
      expect((await pool.query('SELECT 1 FROM venture_rocks WHERE node_id = $1', [a.id])).rowCount).toBe(0);
    });

    it('removes a secret from the words before they are kept', async () => {
      const b = await biz('Secrets');
      const r = await rock(b.id, 'Move the bank password: Sup3r-Secret!9 to the vault');
      expect(r.title).toContain('[secret removed]');
      const t = await traction.createTask({ rockId: r.id }, { title: 'x', owner: 'owner', description: 'login password: Sup3r-Secret!9' });
      expect(t.description).toContain('[secret removed]');
    });
  });
});
