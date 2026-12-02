// A business's weekly meeting against real Postgres (ADR-090): starting one, keeping notes, closing it with a rating and a
// snapshot of where the plan stood, and that a closed meeting never changes. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { IssueStore } from '../../src/ventures/issue-store.js';
import { ScorecardStore } from '../../src/ventures/scorecard-store.js';
import { MeetingStore, MAX_NOTE_LENGTH, HEALTH_COMPONENTS, type MeetingSnapshot, type PlanningSnapshot } from '../../src/ventures/meeting-store.js';
import { quarterOf, shiftQuarter } from '../../src/ventures/quarters.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger: Logger = pino({ level: 'silent' });

describeIf('projects: the weekly meeting', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let traction: TractionStore;
  let issues: IssueStore;
  let card: ScorecardStore;
  let meetings: MeetingStore;

  const wipe = async () => {
    await pool.query(`DELETE FROM tasks WHERE id IN (SELECT l.task_id FROM venture_task_links l JOIN venture_nodes n ON n.id = l.node_id WHERE n.name LIKE 'N-%')`);
    for (let pass = 0; pass < 5; pass += 1) {
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'N-%' AND id NOT IN (SELECT parent_id FROM venture_nodes WHERE parent_id IS NOT NULL)`);
    }
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    const taskRepo = new TaskRepo(pool, new EventBus(logger), logger, 'UTC');
    nodes = new NodeStore(pool);
    traction = new TractionStore(pool, taskRepo, 'UTC');
    issues = new IssueStore(pool);
    card = new ScorecardStore(pool, issues, 'UTC');
    meetings = new MeetingStore(pool, card, traction, 'UTC');
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const biz = (name: string) => nodes.create({ name: `N-${name}` });
  const today = () => new Date().toISOString().slice(0, 10);

  it('starts held today, one at a time, and lists the open meeting apart from the closed ones', async () => {
    const b = await biz('Shop');
    expect(await meetings.list(b.id)).toEqual({ open: [], recent: [] });
    const m = await meetings.start(b.id);
    expect(m).toMatchObject({ nodeId: b.id, kind: 'weekly', status: 'open', heldOn: today(), notes: {}, rating: null, snapshot: null, closedAt: null });
    await expect(meetings.start(b.id)).rejects.toMatchObject({ kind: 'conflict' });
    expect((await meetings.list(b.id)).open[0]?.id).toBe(m.id);
    await expect(meetings.start(b.id, 'monthly')).rejects.toThrow('kind must be');
    await expect(meetings.list('11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ kind: 'not_found' });
    expect((await meetings.get(m.id)).id).toBe(m.id);
    await expect(meetings.get('11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps notes for the parts of the meeting, merging, clearing, refusing what does not belong, and removing secrets', async () => {
    const b = await biz('Shop');
    const m = await meetings.start(b.id);
    expect((await meetings.saveNotes(m.id, { checkin: 'Good news: a big order', headlines: '  A customer wrote in ' })).notes).toEqual({ checkin: 'Good news: a big order', headlines: 'A customer wrote in' });
    expect((await meetings.saveNotes(m.id, { issues: 'Late deliveries' })).notes).toEqual({ checkin: 'Good news: a big order', headlines: 'A customer wrote in', issues: 'Late deliveries' });
    expect((await meetings.saveNotes(m.id, { headlines: '' })).notes).toEqual({ checkin: 'Good news: a big order', issues: 'Late deliveries' });
    await expect(meetings.saveNotes(m.id, { lunch: 'x' })).rejects.toThrow('can be kept for');
    await expect(meetings.saveNotes(m.id, { checkin: 'x'.repeat(MAX_NOTE_LENGTH + 1) })).rejects.toThrow('at most');
    await expect(meetings.saveNotes(m.id, 'text')).rejects.toThrow('object');
    const secret = await meetings.saveNotes(m.id, { wrapup: 'The vendor password: Sup3r-Secret!9 was shared' });
    expect(secret.notes.wrapup).toContain('[secret removed]');
    expect(JSON.stringify(await meetings.get(m.id))).not.toContain('Sup3r');
  });

  it('closes with a rating from 1 to 10 and a snapshot of the scorecard, rocks, to-dos and issues', async () => {
    const b = await biz('Shop');
    const week = (await card.scorecard(b.id)).currentWeek;
    const sales = await card.createMeasurable(b.id, { name: 'Sales', unit: 'currency', currency: 'CAD', owner: 'owner', target: 1000 });
    const orders = await card.createMeasurable(b.id, { name: 'Orders', unit: 'count', owner: 'owner', direction: 'at_most', target: 50 });
    await card.createMeasurable(b.id, { name: 'No number', unit: 'count', owner: 'owner' });
    await card.setValue(sales.id, week, 400);
    await card.setValue(orders.id, week, 20);
    await card.setValue(sales.id, (await card.scorecard(b.id)).weeks[11]!, 900);
    const quarterStart = (await traction.traction(b.id)).quarter.start;
    const rock = await traction.createRock(b.id, { title: 'Open the store', owner: 'owner', quarterStart, isCompanyRock: true });
    await traction.createRock(b.id, { title: 'Dropped idea', owner: 'owner', quarterStart, status: 'dropped' }).then(r => traction.updateRock(r.id, { status: 'dropped' }));
    const t1 = await traction.createTask({ rockId: rock.id }, { title: 'Sign the lease', owner: 'owner' });
    await traction.createTask({ rockId: rock.id }, { title: 'Order shelves', owner: 'curia' });
    await traction.updateTask(t1.taskId, { status: 'done' });

    const m = await meetings.start(b.id);
    const today1 = today();
    const doneTodo = await traction.createTask({ todoNodeId: b.id }, { title: 'N-Call the bank', owner: 'owner', dueOn: today1 });
    await traction.createTask({ todoNodeId: b.id }, { title: 'N-Pay the invoice', owner: 'owner', dueOn: today1 });
    const away = await traction.createTask({ todoNodeId: b.id }, { title: 'N-Dropped', owner: 'owner', dueOn: today1 });
    await traction.createTask({ todoNodeId: b.id }, { title: 'N-Next month', owner: 'owner', dueOn: '2099-01-01' });
    await traction.updateTask(doneTodo.taskId, { status: 'done' });
    await traction.updateTask(away.taskId, { status: 'cancelled' });
    const solved = await issues.create(b.id, { title: 'Late deliveries' });
    await issues.create(b.id, { title: 'Hiring', horizon: 'long_term' });
    await issues.update(solved.id, { status: 'solved' });

    await expect(meetings.close(m.id, 0)).rejects.toThrow('from 1 to 10');
    await expect(meetings.close(m.id, 11)).rejects.toThrow('from 1 to 10');
    await expect(meetings.close(m.id, 7.5)).rejects.toThrow('from 1 to 10');
    await expect(meetings.close(m.id, '8')).rejects.toThrow('from 1 to 10');
    const closed = await meetings.close(m.id, 8);
    expect(closed).toMatchObject({ status: 'closed', rating: 8 });
    expect(closed.closedAt).not.toBeNull();
    const snap = closed.snapshot as MeetingSnapshot;
    expect(snap.week).toBe(week);
    expect(snap.scorecard.map(s => [s.name, s.value, s.previous, s.onTrack])).toEqual([['Sales', 400, 900, false], ['Orders', 20, null, true], ['No number', null, null, null]]);
    expect(snap.scorecard[0]).toMatchObject({ unit: 'currency', currency: 'CAD', direction: 'at_least', target: 1000 });
    expect(snap.rocks).toEqual({ quarterStart, items: [{ title: 'Open the store', owner: 'owner', status: 'on_track', isCompanyRock: true, tasksDone: 1, tasksTotal: 2 }] });
    expect(snap.todos).toEqual({ done: 1, total: 2, rate: 50 });
    expect(snap.issues).toEqual({ solved: ['Late deliveries'], raised: 2, openShortTerm: 0, openLongTerm: 1 });
  });

  it('never changes once closed, and then another can be started; the recent list is newest first', async () => {
    const b = await biz('Shop');
    const first = await meetings.start(b.id);
    await meetings.close(first.id, 6);
    await expect(meetings.saveNotes(first.id, { checkin: 'x' })).rejects.toMatchObject({ kind: 'conflict' });
    await expect(meetings.close(first.id, 9)).rejects.toMatchObject({ kind: 'conflict' });
    await expect(meetings.discard(first.id)).rejects.toMatchObject({ kind: 'conflict' });
    await expect(pool.query(`UPDATE venture_meetings SET rating = 1 WHERE id = $1`, [first.id])).rejects.toMatchObject({ constraint: 'venture_meetings_closed_immutable' });
    const second = await meetings.start(b.id);
    expect((await meetings.list(b.id)).open[0]?.id).toBe(second.id);
    await meetings.close(second.id, 9);
    const list = await meetings.list(b.id);
    expect(list.open).toEqual([]);
    expect(list.recent.map(m => m.rating)).toEqual([9, 6]);
  });

  it('throws away an open meeting, and is not started, changed or closed on an archived business', async () => {
    const b = await biz('Shop');
    const m = await meetings.start(b.id);
    await meetings.discard(m.id);
    expect((await meetings.list(b.id)).open).toEqual([]);
    await expect(meetings.discard(m.id)).rejects.toMatchObject({ kind: 'not_found' });
    const c = await biz('Archived');
    const open = await meetings.start(c.id);
    await nodes.archive(c.id);
    await expect(meetings.start(c.id)).rejects.toThrow('Restore the business');
    await expect(meetings.saveNotes(open.id, { checkin: 'x' })).rejects.toThrow('Restore the business');
    await expect(meetings.close(open.id, 5)).rejects.toThrow('Restore the business');
    expect((await meetings.list(c.id)).open[0]?.id).toBe(open.id);
    await pool.query('DELETE FROM venture_nodes WHERE id = $1', [c.id]);
    expect((await pool.query('SELECT 1 FROM venture_meetings WHERE id = $1', [open.id])).rowCount).toBe(0);
  });

  describe('quarterly and yearly planning', () => {
    const rate = (id: string, value = 4) => meetings.saveNotes(id, undefined, Object.fromEntries(HEALTH_COMPONENTS.map(c => [c, value])));
    const thisQuarter = () => quarterOf(today(), 1);

    it('review the quarter that holds today unless another is named, one of each kind open beside a weekly one', async () => {
      const b = await biz('Shop');
      const weekly = await meetings.start(b.id);
      const q = await meetings.start(b.id, 'quarterly');
      expect(q).toMatchObject({ kind: 'quarterly', quarterStart: thisQuarter().start, health: {}, status: 'open' });
      expect(weekly.quarterStart).toBeNull();
      await expect(meetings.start(b.id, 'quarterly')).rejects.toThrow('quarterly meeting is already open');
      const annual = await meetings.start(b.id, 'annual', shiftQuarter(thisQuarter().start, -1, 1).start);
      expect(annual.quarterStart).toBe(shiftQuarter(thisQuarter().start, -1, 1).start);
      expect((await meetings.list(b.id)).open.map(m => m.kind).sort()).toEqual(['annual', 'quarterly', 'weekly']);
      await expect(meetings.start((await biz('Other')).id, 'quarterly', '2031-02-01')).rejects.toThrow('first day of one of the business');
      await expect(meetings.start((await biz('Third')).id, 'weekly', '2031-01-01')).rejects.toThrow('Only a planning meeting');
    });

    it('keep notes only for the parts of their own agenda, and rate six parts of the business from 1 to 5', async () => {
      const b = await biz('Shop');
      const weekly = await meetings.start(b.id);
      const q = await meetings.start(b.id, 'quarterly');
      await expect(meetings.saveNotes(weekly.id, { review: 'x' })).rejects.toThrow('weekly meeting can be kept for');
      await expect(meetings.saveNotes(q.id, { headlines: 'x' })).rejects.toThrow('quarterly meeting can be kept for');
      expect((await meetings.saveNotes(q.id, { review: 'We shipped the store', next: 'Three rocks' })).notes).toEqual({ review: 'We shipped the store', next: 'Three rocks' });
      expect((await meetings.saveNotes(q.id, undefined, { vision: 4, people: 2 })).health).toEqual({ vision: 4, people: 2 });
      expect((await meetings.saveNotes(q.id, undefined, { people: 3, data: 5 })).health).toEqual({ vision: 4, people: 3, data: 5 });
      expect((await meetings.saveNotes(q.id, undefined, { vision: null })).health).toEqual({ people: 3, data: 5 });
      await expect(meetings.saveNotes(q.id, undefined, { vision: 6 })).rejects.toThrow('rated from 1 to 5');
      await expect(meetings.saveNotes(q.id, undefined, { vision: 2.5 })).rejects.toThrow('rated from 1 to 5');
      await expect(meetings.saveNotes(q.id, undefined, { morale: 3 })).rejects.toThrow('can be rated for');
      await expect(meetings.saveNotes(weekly.id, undefined, { vision: 3 })).rejects.toThrow('Only a planning meeting rates');
    });

    it('close only once every part is rated, recording the quarter as it ended, the next as it was set, and the vision', async () => {
      const b = await biz('Shop');
      const here = thisQuarter();
      const next = shiftQuarter(here.start, 1, 1);
      const done = await traction.createRock(b.id, { title: 'Open the store', owner: 'owner', quarterStart: here.start, isCompanyRock: true });
      const slipped = await traction.createRock(b.id, { title: 'Hire a chemist', owner: 'curia', quarterStart: here.start });
      const dropped = await traction.createRock(b.id, { title: 'Old idea', owner: 'owner', quarterStart: here.start });
      await traction.updateRock(done.id, { status: 'done' });
      await traction.updateRock(dropped.id, { status: 'dropped' });
      await traction.createTask({ rockId: slipped.id }, { title: 'Post the job', owner: 'owner' });
      await traction.carryRock(slipped.id);
      await traction.createRock(b.id, { title: 'Fresh start', owner: 'owner', quarterStart: next.start });
      await issues.create(b.id, { title: 'Hiring', horizon: 'long_term' });

      const m = await meetings.start(b.id, 'quarterly');
      await expect(meetings.close(m.id, 7)).rejects.toThrow('still to rate');
      await meetings.saveNotes(m.id, undefined, { vision: 3, people: 4, data: 5, issues: 2, process: 1 });
      await expect(meetings.close(m.id, 7)).rejects.toThrow('traction still to rate');
      await rate(m.id, 4);
      const closed = await meetings.close(m.id, 7);
      const snap = closed.snapshot as PlanningSnapshot;
      expect(snap).toMatchObject({ kind: 'quarterly', reviewed: here, next, goals: null, vision: { version: null, adoptedAt: null, hasDraft: false } });
      expect(snap.health).toEqual({ vision: 4, people: 4, data: 4, issues: 4, process: 4, traction: 4 });
      expect(snap.rocks.map(r => [r.title, r.status, r.carried, r.tasksTotal])).toEqual([['Open the store', 'done', false, 0], ['Hire a chemist', 'not_done', true, 0]]); // carrying moved its open task to the new rock
      expect((await traction.traction(b.id, next.start)).tasks.map(t => t.title)).toEqual(['Post the job']);
      expect(snap.nextRocks.map(r => [r.title, r.carried])).toEqual([['Hire a chemist', true], ['Fresh start', false]]);
      expect(snap.issues.openLongTerm).toBe(1);
      await expect(meetings.saveNotes(m.id, undefined, { vision: 1 })).rejects.toMatchObject({ kind: 'conflict' });
    });

    it('a yearly one also reviews the year\'s goals and the next year\'s, and records the vision in force', async () => {
      const b = await biz('Shop');
      const here = thisQuarter();
      const year = Number(here.start.slice(0, 4));
      await traction.createGoal(b.id, { title: 'Reach profit', owner: 'owner', targetDate: `${year}-12-31` });
      const missed = await traction.createGoal(b.id, { title: 'Hire two', owner: 'curia', targetDate: `${year}-06-30` });
      await traction.updateGoal(missed.id, { status: 'missed' });
      const gone = await traction.createGoal(b.id, { title: 'Dropped goal', owner: 'owner', targetDate: `${year}-03-01` });
      await traction.updateGoal(gone.id, { status: 'dropped' });
      await traction.createGoal(b.id, { title: 'Double sales', owner: 'owner', targetDate: `${year + 1}-12-31` });
      await pool.query(`INSERT INTO venture_vision_versions (node_id, version, status, content, adopted_at) VALUES ($1, 3, 'current', '{}'::jsonb, now())`, [b.id]);
      await pool.query(`INSERT INTO venture_vision_versions (node_id, version, status, content) VALUES ($1, 4, 'draft', '{}'::jsonb)`, [b.id]);

      const m = await meetings.start(b.id, 'annual');
      await rate(m.id, 3);
      const snap = (await meetings.close(m.id, 9)).snapshot as PlanningSnapshot;
      expect(snap.kind).toBe('annual');
      expect(snap.goals).toMatchObject({ fiscalYear: { start: `${year}-01-01`, end: `${year}-12-31` } });
      expect(snap.goals!.reviewed.map(g => [g.title, g.status])).toEqual([['Reach profit', 'open'], ['Hire two', 'missed']]);
      expect(snap.goals!.next.map(g => g.title)).toEqual(['Double sales']);
      expect(snap.vision).toMatchObject({ version: 3, hasDraft: true });
      expect(snap.vision.adoptedAt).not.toBeNull();
    });
  });
});
