// A business's issues list against real Postgres (ADR-088): ranking, the three steps, solving and reopening, escalating to
// the business above, and to-dos made from an issue. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { IssueStore, MAX_OPEN_ISSUES } from '../../src/ventures/issue-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger: Logger = pino({ level: 'silent' });

describeIf('projects: the issues list', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let traction: TractionStore;
  let issues: IssueStore;
  let taskRepo: TaskRepo;

  const wipe = async () => {
    await pool.query(`DELETE FROM tasks WHERE title LIKE 'N-%'`);
    await pool.query(`DELETE FROM tasks WHERE id IN (SELECT l.task_id FROM venture_task_links l JOIN venture_nodes n ON n.id = l.node_id WHERE n.name LIKE 'N-%')`);
    for (let pass = 0; pass < 5; pass += 1) {
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'N-%' AND id NOT IN (SELECT parent_id FROM venture_nodes WHERE parent_id IS NOT NULL)`);
    }
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    taskRepo = new TaskRepo(pool, new EventBus(logger), logger, 'UTC');
    nodes = new NodeStore(pool);
    traction = new TractionStore(pool, taskRepo, 'UTC');
    issues = new IssueStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const biz = (name: string, extra: Record<string, unknown> = {}) => nodes.create({ name: `N-${name}`, ...extra });
  const issue = (nodeId: string, t: string, extra: Record<string, unknown> = {}) => issues.create(nodeId, { title: t, ...extra });
  const titles = async (nodeId: string) => (await issues.list(nodeId)).map(i => `${i.horizon === 'short_term' ? 'S' : 'L'}:${i.title}`);

  it('keeps short-term issues ahead of long-term ones, each in the order it was raised, and moves them up and down', async () => {
    const b = await biz('Issues');
    const a = await issue(b.id, 'A');
    const c = await issue(b.id, 'C');
    const d = await issue(b.id, 'D', { horizon: 'long_term' });
    await issue(b.id, 'B');
    expect(await titles(b.id)).toEqual(['S:A', 'S:C', 'S:B', 'L:D']);
    await issues.move(c.id, 'down');
    expect(await titles(b.id)).toEqual(['S:A', 'S:B', 'S:C', 'L:D']);
    await issues.move(c.id, 'up');
    await issues.move(c.id, 'up');
    expect(await titles(b.id)).toEqual(['S:C', 'S:A', 'S:B', 'L:D']);
    // At either end it stays where it is, and a long-term issue only moves among long-term ones.
    await issues.move(c.id, 'up');
    await issues.move(d.id, 'down');
    expect(await titles(b.id)).toEqual(['S:C', 'S:A', 'S:B', 'L:D']);
    expect(a.raisedBy).toBe('owner');
    await expect(issues.move(a.id, 'sideways')).rejects.toThrow('direction must be');
  });

  it('is worked through in three steps, and solving, dropping and reopening it keeps its words', async () => {
    const b = await biz('Steps');
    const first = await issue(b.id, '  Late   deliveries ', { detail: 'Three this month' });
    expect(first).toMatchObject({ title: 'Late deliveries', detail: 'Three this month', status: 'open', solvedAt: null, source: 'manual', todos: [] });
    await issue(b.id, 'Second');
    const worked = await issues.update(first.id, { rootCause: 'One carrier', discussion: 'Switch or add a second', solution: 'Add a second carrier' });
    expect(worked).toMatchObject({ rootCause: 'One carrier', discussion: 'Switch or add a second', solution: 'Add a second carrier' });
    const solved = await issues.update(first.id, { status: 'solved' });
    expect(solved.status).toBe('solved');
    expect(solved.solvedAt).not.toBeNull();
    expect(await titles(b.id)).toEqual(['S:Second', 'S:Late deliveries']);
    const reopened = await issues.update(first.id, { status: 'open' });
    expect(reopened).toMatchObject({ status: 'open', solvedAt: null, solution: 'Add a second carrier' });
    expect(await titles(b.id)).toEqual(['S:Second', 'S:Late deliveries']);
    expect((await issues.update(first.id, { status: 'dropped' })).solvedAt).toBeNull();
    await expect(issues.update(first.id, { status: 'finished' })).rejects.toThrow('status must be');
    await expect(issues.update('11111111-1111-4111-8111-111111111111', { title: 'x' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('goes to the end of the other list when its kind changes, and forgets issues finished over three months ago', async () => {
    const b = await biz('Kinds');
    const a = await issue(b.id, 'A');
    await issue(b.id, 'B');
    await issue(b.id, 'L1', { horizon: 'long_term' });
    await issues.update(a.id, { horizon: 'long_term' });
    expect(await titles(b.id)).toEqual(['S:B', 'L:L1', 'L:A']);
    const old = await issue(b.id, 'Old');
    await issues.update(old.id, { status: 'solved' });
    await pool.query(`UPDATE venture_issues SET updated_at = now() - interval '120 days' WHERE id = $1`, [old.id]);
    expect(await titles(b.id)).toEqual(['S:B', 'L:L1', 'L:A']);
  });

  it('refuses a missing title, a kind or raiser that is not one, and removes secrets', async () => {
    const b = await biz('Words');
    await expect(issue(b.id, '   ')).rejects.toThrow('Give the issue a title');
    await expect(issue(b.id, 'x', { horizon: 'someday' })).rejects.toThrow('horizon must be');
    await expect(issue(b.id, 'x', { raisedBy: 'nobody' })).rejects.toThrow('raisedBy must be');
    const made = await issue(b.id, 'Vendor login', { detail: 'The password: Sup3r-Secret!9 is shared' });
    expect(made.detail).toContain('[secret removed]');
    expect(JSON.stringify(await issues.list(b.id))).not.toContain('Sup3r');
  });

  it('is capped, and cannot be raised on an archived business', async () => {
    const b = await biz('Many');
    for (let i = 0; i < MAX_OPEN_ISSUES; i += 1) await pool.query(`INSERT INTO venture_issues (node_id, horizon, title, raised_by, rank) VALUES ($1, 'short_term', $2, 'owner', $3)`, [b.id, `i${i}`, i]);
    await expect(issue(b.id, 'one too many')).rejects.toMatchObject({ kind: 'conflict' });
    const c = await biz('Archived');
    const kept = await issue(c.id, 'Kept');
    await nodes.archive(c.id);
    await expect(issue(c.id, 'x')).rejects.toThrow('Restore the business');
    await expect(issues.update(kept.id, { title: 'y' })).rejects.toThrow('Restore the business');
    expect((await issues.list(c.id)).map(i => i.title)).toEqual(['Kept']);
  });

  describe('to-dos from an issue', () => {
    it('are manual-only to-dos that point back at it, and drop off the issue once finished', async () => {
      const b = await biz('Todos');
      const i = await issue(b.id, 'Late deliveries');
      const made = await traction.createTask({ issueId: i.id }, { title: 'Ask the carrier', owner: 'owner', dueOn: '2031-05-01' });
      const hers = await traction.createTask({ issueId: i.id }, { title: 'List the late orders', owner: 'curia' });
      expect(made).toMatchObject({ kind: 'todo', issueId: i.id, rockId: null, goalId: null, owner: 'owner', dueOn: '2031-05-01' });
      expect((await taskRepo.getTask(made.taskId))?.manualOnly).toBe(true);
      // The one with no day is due in a week, so it comes before one due years away.
      expect((await issues.list(b.id))[0]!.todos.map(t => t.title)).toEqual(['List the late orders', 'Ask the carrier']);
      expect((await traction.todos(b.id)).map(t => t.issueId)).toEqual([i.id, i.id]);
      await traction.updateTask(made.taskId, { status: 'done' });
      expect((await issues.list(b.id))[0]!.todos.map(t => t.title)).toEqual(['List the late orders']);
      expect(hers.owner).toBe('curia');
    });

    it('cannot be made from a solved issue, an unknown one, or another business\'s', async () => {
      const a = await biz('A');
      const b = await biz('B');
      const solved = await issue(a.id, 'Done');
      await issues.update(solved.id, { status: 'solved' });
      await expect(traction.createTask({ issueId: solved.id }, { title: 'x', owner: 'owner' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(traction.createTask({ issueId: '11111111-1111-4111-8111-111111111111' }, { title: 'x', owner: 'owner' })).rejects.toMatchObject({ kind: 'not_found' });
      const open = await issue(a.id, 'Open');
      const todo = await traction.createTask({ todoNodeId: b.id }, { title: 'N-elsewhere', owner: 'owner' });
      await expect(pool.query('UPDATE venture_task_links SET issue_id = $2 WHERE task_id = $1', [todo.taskId, open.id])).rejects.toMatchObject({ code: '23503' });
    });
  });

  describe('escalating', () => {
    it('hands an open issue to the business above, last in its list, and leaves its to-dos behind untied', async () => {
      const company = await biz('Holdings', { kind: 'company' });
      const shop = await biz('Shop', { parentId: company.id });
      await issue(company.id, 'Existing');
      const i = await issue(shop.id, 'Cash is tight', { horizon: 'long_term' });
      const todo = await traction.createTask({ issueId: i.id }, { title: 'Review the budget', owner: 'owner' });
      const moved = await issues.escalate(i.id);
      expect(moved).toMatchObject({ nodeId: company.id, horizon: 'long_term', title: 'Cash is tight', status: 'open' });
      expect(await titles(company.id)).toEqual(['S:Existing', 'L:Cash is tight']);
      expect(await titles(shop.id)).toEqual([]);
      const left = (await traction.todos(shop.id)).find(t => t.taskId === todo.taskId);
      expect(left).toMatchObject({ title: 'Review the budget', issueId: null, nodeId: shop.id });
    });

    it('is refused with nowhere to go, from a finished issue, and into an archived business', async () => {
      const company = await biz('Holdings', { kind: 'company' });
      const shop = await biz('Shop', { parentId: company.id });
      const top = await issue(company.id, 'Top');
      await expect(issues.escalate(top.id)).rejects.toMatchObject({ kind: 'conflict' });
      const done = await issue(shop.id, 'Done');
      await issues.update(done.id, { status: 'solved' });
      await expect(issues.escalate(done.id)).rejects.toThrow('Only an open issue');
      const open = await issue(shop.id, 'Open');
      await pool.query('UPDATE venture_nodes SET archived_at = now() WHERE id = $1', [company.id]);
      await expect(issues.escalate(open.id)).rejects.toThrow('archived');
      await pool.query('UPDATE venture_nodes SET archived_at = NULL WHERE id = $1', [company.id]);
    });
  });

  it('goes with its business, and only open ones can be moved', async () => {
    const b = await biz('Gone');
    const i = await issue(b.id, 'x');
    await issues.update(i.id, { status: 'dropped' });
    await expect(issues.move(i.id, 'up')).rejects.toMatchObject({ kind: 'conflict' });
    await pool.query('DELETE FROM venture_nodes WHERE id = $1', [b.id]);
    expect((await pool.query('SELECT 1 FROM venture_issues WHERE id = $1', [i.id])).rowCount).toBe(0);
  });
});
