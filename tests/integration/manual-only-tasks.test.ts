// Manual-only tasks against real Postgres (ADR-086): a task under a business plan is worked by hand, and nothing may
// wake it, give it subtasks or complete it from sent mail. Each way a wake can start is tried here, with a task that is
// old, overdue and Curia's: the very kind the heartbeat would otherwise pick first. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { ManualOnlyTaskError } from '../../src/db/manual-only.js';
import { SchedulerService } from '../../src/scheduler/scheduler-service.js';
import { BacklogHeartbeat } from '../../src/scheduler/backlog-heartbeat.js';
import { isChildDispatchable } from '../../src/agents/plan-frontier.js';
import { isContinuationEligible, isPlanParentWakeEligible } from '../../src/agents/resumable-continuation.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

const PREFIX = 'ManualOnly Test';
const logger: Logger = pino({ level: 'silent' });
const LONG_AGO = '1999-01-01T00:00:00Z';

describeIf('manual-only tasks (ADR-086)', () => {
  let pool: pg.Pool;
  let repo: TaskRepo;
  let scheduler: SchedulerService;

  const cleanup = async () => {
    await pool.query('DELETE FROM scheduled_jobs WHERE task_id IN (SELECT id FROM tasks WHERE title LIKE $1)', [`${PREFIX}%`]);
    await pool.query('DELETE FROM tasks WHERE title LIKE $1', [`${PREFIX}%`]);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
  });
  beforeEach(async () => {
    await cleanup();
    const bus = new EventBus(logger);
    repo = new TaskRepo(pool, bus, logger, 'UTC');
    scheduler = new SchedulerService(pool, bus, logger, 'UTC');
  });
  afterAll(async () => { await cleanup(); await pool.end(); });

  const manual = (name: string, owner: 'ceo' | 'curia' = 'curia', dueAt = new Date('2000-01-01T00:00:00Z')) =>
    repo.createManualTask({ agentId: 'coordinator', title: `${PREFIX} ${name}`, owner, dueAt });
  const age = (id: string) => pool.query('UPDATE tasks SET updated_at = $2 WHERE id = $1', [id, LONG_AGO]);
  const jobsFor = async (id: string) => (await pool.query('SELECT status FROM scheduled_jobs WHERE task_id = $1', [id])).rows;
  const heartbeat = () => new BacklogHeartbeat({
    pool, logger, schedulerService: scheduler, eligibleAgents: new Set(['coordinator']), intervalMinutes: 60,
    maxWakesPerTick: 50, idleThresholdHours: 0, staleWaitThresholdHours: 0,
  });

  it('creates a task for the owner or for Curia, open, ceo-sourced, with no wake, parent or blocker', async () => {
    const mine = await manual('mine', 'ceo');
    const hers = await manual('hers', 'curia');
    expect(mine).toMatchObject({ manualOnly: true, owner: 'ceo', source: 'ceo', status: 'open', parentTaskId: null, blockedByTaskId: null });
    expect(hers).toMatchObject({ manualOnly: true, owner: 'curia' });
    expect(await jobsFor(mine.id)).toEqual([]);
    expect(await jobsFor(hers.id)).toEqual([]);
    expect((await repo.getTask(hers.id))?.manualOnly).toBe(true);
    expect((await repo.listTasks({ owner: 'curia' })).find(t => t.id === hers.id)?.manualOnly).toBe(true);
  });

  it('is not picked up by the heartbeat, though old, overdue and Curia\'s, while an ordinary task like it is', async () => {
    const hers = await manual('hers', 'curia');
    const waiting = await manual('waiting', 'curia');
    await pool.query(`UPDATE tasks SET status = 'waiting' WHERE id = $1`, [waiting.id]);
    const ordinary = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} ordinary`, owner: 'curia', source: 'coordinator', sourceAgentId: 'coordinator', dueAt: new Date('2000-01-01T00:00:00Z') });
    // Older than anything else in the database, so the heartbeat would reach for them first.
    await age(hers.id);
    await age(waiting.id);
    await pool.query('UPDATE tasks SET updated_at = $2 WHERE id = $1', [ordinary.id, '1999-06-01T00:00:00Z']);

    await heartbeat().tick();

    expect(await jobsFor(hers.id)).toEqual([]);
    expect(await jobsFor(waiting.id)).toEqual([]);
    expect(await jobsFor(ordinary.id)).toEqual([{ status: 'pending' }]);
  });

  it('refuses a wake time, whether set later or at creation under it, and a subtask', async () => {
    const hers = await manual('hers', 'curia');
    await expect(repo.updateTask(hers.id, { wakeAt: new Date(Date.now() + 60_000) })).rejects.toBeInstanceOf(ManualOnlyTaskError);
    await expect(repo.updateTask(hers.id, { wakeAt: new Date(Date.now() - 60_000) })).rejects.toBeInstanceOf(ManualOnlyTaskError);
    await expect(repo.createTask({ agentId: 'coordinator', title: `${PREFIX} child`, parentTaskId: hers.id })).rejects.toBeInstanceOf(ManualOnlyTaskError);
    await expect(repo.createTask({ agentId: 'coordinator', title: `${PREFIX} child`, parentTaskId: hers.id, wakeAt: new Date() })).rejects.toBeInstanceOf(ManualOnlyTaskError);
    expect(await jobsFor(hers.id)).toEqual([]);
    // Anything else about it may still change: its note, its status.
    expect((await repo.updateTask(hers.id, { progressNote: 'looked at it', status: 'in_progress' }))?.status).toBe('in_progress');
  });

  it('is never woken by the scheduler: not by the heartbeat, a plan, a continuation or a meeting, which all use enqueueTaskWake', async () => {
    const hers = await manual('hers', 'curia');
    await expect(scheduler.enqueueTaskWake({ taskId: hers.id, agentId: 'coordinator', runAt: new Date(), createdBy: 'plan-frontier' })).rejects.toBeInstanceOf(ManualOnlyTaskError);
    await expect(scheduler.enqueueTaskWake({ taskId: hers.id, agentId: 'coordinator', runAt: new Date() })).rejects.toBeInstanceOf(ManualOnlyTaskError);
    expect(await jobsFor(hers.id)).toEqual([]);
    // The checks the plan and continuation paths make first say the same.
    expect(isPlanParentWakeEligible(hers)).toBe(false);
    expect(isContinuationEligible(hers)).toBe(false);
    expect(isChildDispatchable(hers, new Map(), false)).toBe(false);
  });

  it('can be finished and reopened, and reopening brings back no wake', async () => {
    const hers = await manual('hers', 'curia');
    expect((await repo.completeTask(hers.id, 'done by hand'))?.status).toBe('done');
    const reopened = await repo.reopenTask(hers.id, 'oops');
    expect(reopened).toMatchObject({ status: 'open', manualOnly: true });
    expect(await jobsFor(hers.id)).toEqual([]);
  });

  describe('the database, when code gets it wrong', () => {
    it('refuses a wake that is waiting or running, however it is made', async () => {
      const hers = await manual('hers', 'curia');
      const insert = (status: string) => pool.query(
        `INSERT INTO scheduled_jobs (agent_id, run_at, task_payload, status, next_run_at, created_by, timezone, task_id)
         VALUES ('coordinator', now(), '{"type":"task-wake"}'::jsonb, $1, now(), 'test', 'UTC', $2)`, [status, hers.id]);
      await expect(insert('pending')).rejects.toMatchObject({ constraint: 'scheduled_jobs_manual_only_task' });
      await expect(insert('running')).rejects.toMatchObject({ constraint: 'scheduled_jobs_manual_only_task' });
      // A finished row is only history, and later bringing it back to life is refused as well.
      await insert('cancelled');
      await expect(pool.query(`UPDATE scheduled_jobs SET status = 'pending' WHERE task_id = $1`, [hers.id])).rejects.toMatchObject({ constraint: 'scheduled_jobs_manual_only_task' });
    });

    it('refuses a subtask, a parent, a task made manual with subtasks or a wake waiting, and making one automatic again', async () => {
      const hers = await manual('hers', 'curia');
      await expect(pool.query(`INSERT INTO tasks (agent_id, title, intent_anchor, progress, error_budget, parent_task_id) VALUES ('coordinator', $1, 'x', '{}'::jsonb, '{}'::jsonb, $2)`, [`${PREFIX} kid`, hers.id]))
        .rejects.toMatchObject({ constraint: 'tasks_manual_only_no_children' });
      await expect(pool.query(`INSERT INTO tasks (agent_id, title, intent_anchor, progress, error_budget, parent_task_id, manual_only) VALUES ('coordinator', $1, 'x', '{}'::jsonb, '{}'::jsonb, $2, true)`, [`${PREFIX} kid`, (await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} p` })).id]))
        .rejects.toMatchObject({ constraint: 'tasks_manual_only_no_parent_ck' });
      const parent = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} parent` });
      await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} child`, parentTaskId: parent.id });
      await expect(pool.query('UPDATE tasks SET manual_only = true WHERE id = $1', [parent.id])).rejects.toMatchObject({ constraint: 'tasks_manual_only_no_children' });
      const woken = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} woken`, wakeAt: new Date(Date.now() + 3_600_000) });
      await expect(pool.query('UPDATE tasks SET manual_only = true WHERE id = $1', [woken.id])).rejects.toMatchObject({ constraint: 'tasks_manual_only_has_wake' });
      await expect(pool.query('UPDATE tasks SET manual_only = false WHERE id = $1', [hers.id])).rejects.toMatchObject({ constraint: 'tasks_manual_only_one_way' });
    });

    it('lets a task become manual once its wakes are cancelled', async () => {
      const woken = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} woken`, wakeAt: new Date(Date.now() + 3_600_000) });
      await pool.query(`UPDATE scheduled_jobs SET status = 'cancelled' WHERE task_id = $1`, [woken.id]);
      await pool.query('UPDATE tasks SET manual_only = true WHERE id = $1', [woken.id]);
      expect((await repo.getTask(woken.id))?.manualOnly).toBe(true);
    });
  });

  it('leaves ordinary tasks as they were: a wake at creation, a wake later, children and a plan', async () => {
    const woken = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} woken`, wakeAt: new Date(Date.now() + 3_600_000) });
    expect(await jobsFor(woken.id)).toEqual([{ status: 'pending' }]);
    const plain = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} plain` });
    await repo.updateTask(plain.id, { wakeAt: new Date(Date.now() + 3_600_000) });
    expect(await jobsFor(plain.id)).toEqual([{ status: 'pending' }]);
    const kid = await repo.createTask({ agentId: 'coordinator', title: `${PREFIX} kid`, parentTaskId: plain.id });
    expect(kid.parentTaskId).toBe(plain.id);
    await scheduler.enqueueTaskWake({ taskId: kid.id, agentId: 'coordinator', runAt: new Date() });
    expect(await jobsFor(kid.id)).toEqual([{ status: 'pending' }]);
  });
});
