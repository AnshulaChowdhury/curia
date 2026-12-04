// A personal project, against real Postgres (ADR-098): it keeps a weekly scorecard, issues, to-dos and files, and nothing else
// of a business's plan; it stands on its own; a business becomes one only while nothing would be hidden; and the
// Project Manager proposes nothing for it that it does not keep. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { VisionStore } from '../../src/ventures/vision-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { IssueStore } from '../../src/ventures/issue-store.js';
import { ScorecardStore } from '../../src/ventures/scorecard-store.js';
import { MeetingStore } from '../../src/ventures/meeting-store.js';
import { VentureProposalStore } from '../../src/ventures/assistant/proposal-store.js';
import { VentureFileStore } from '../../src/ventures/file-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger: Logger = pino({ level: 'silent' });
const CHAT = 'chat-personal-0001';

describeIf('projects: a personal project', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let vision: VisionStore;
  let traction: TractionStore;
  let issues: IssueStore;
  let scorecards: ScorecardStore;
  let meetings: MeetingStore;
  let proposals: VentureProposalStore;

  const wipe = async () => {
    await pool.query(`DELETE FROM tasks WHERE id IN (SELECT l.task_id FROM venture_task_links l JOIN venture_nodes n ON n.id = l.node_id WHERE n.name LIKE 'Me-%')`);
    // Children first: a node with live children cannot go before them.
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'Me-%' AND parent_id IS NOT NULL`);
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'Me-%'`);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    const taskRepo = new TaskRepo(pool, new EventBus(logger), logger, 'UTC');
    nodes = new NodeStore(pool);
    vision = new VisionStore(pool);
    traction = new TractionStore(pool, taskRepo, 'UTC');
    issues = new IssueStore(pool);
    scorecards = new ScorecardStore(pool, issues, 'UTC');
    meetings = new MeetingStore(pool, scorecards, traction, 'UTC');
    proposals = new VentureProposalStore(pool, taskRepo, logger, 'UTC');
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  it('keeps a scorecard, issues, to-dos and files', async () => {
    const me = await nodes.create({ name: 'Me-Fitness', kind: 'personal' });
    expect(me.kind).toBe('personal');
    await scorecards.createMeasurable(me.id, { name: 'Runs', unit: 'count', owner: 'owner', target: 3 });
    await issues.create(me.id, { title: 'Knee hurts after long runs', horizon: 'short_term', raisedBy: 'owner' });
    await traction.createTask({ todoNodeId: me.id }, { title: 'Book a physio', owner: 'owner' });
    expect((await scorecards.scorecard(me.id)).rows.map(r => r.name)).toEqual(['Runs']);
    expect((await issues.list(me.id)).map(i => i.title)).toEqual(['Knee hurts after long runs']);
    expect((await traction.todos(me.id)).map(t => t.title)).toEqual(['Book a physio']);
    const files = new VentureFileStore(pool);
    await files.upload(me.id, 'training-plan.md', 'other', Buffer.from('# Week 1\nThree easy runs'));
    expect((await files.list(me.id)).map(f => f.filename)).toEqual(['training-plan.md']);
  });

  it('refuses a vision, goals, rocks and meetings, saying what it keeps', async () => {
    const me = await nodes.create({ name: 'Me-Refuse', kind: 'personal' });
    const quarter = (await traction.traction(me.id)).quarter.start;
    await expect(vision.saveDraft(me.id, { coreFocus: { purpose: 'x' } }, null)).rejects.toThrow(/A personal project has no vision: it keeps a scorecard, issues, to-dos and files/);
    await expect(traction.createGoal(me.id, { title: 'g', owner: 'owner', targetDate: '2027-12-31' })).rejects.toThrow(/no goals/);
    await expect(traction.createRock(me.id, { title: 'r', owner: 'owner', quarterStart: quarter })).rejects.toThrow(/no rocks/);
    await expect(meetings.start(me.id)).rejects.toThrow(/no meetings/);
  });

  it('stands on its own: not under a business, and holding none', async () => {
    const biz = await nodes.create({ name: 'Me-Biz' });
    await expect(nodes.create({ name: 'Me-Under', kind: 'personal', parentId: biz.id })).rejects.toThrow(/stands on its own/);
    const me = await nodes.create({ name: 'Me-Alone', kind: 'personal' });
    await expect(nodes.create({ name: 'Me-Child', parentId: me.id })).rejects.toThrow(/cannot hold other projects/);
    await expect(nodes.update(me.id, { parentId: biz.id })).rejects.toThrow(/stands on its own/);
    const other = await nodes.create({ name: 'Me-Other' });
    await expect(nodes.update(other.id, { parentId: me.id })).rejects.toThrow(/cannot hold other projects/);
  });

  it('becomes a business and back only while nothing would be hidden', async () => {
    const biz = await nodes.create({ name: 'Me-Shop' });
    const quarter = (await traction.traction(biz.id)).quarter.start;
    await traction.createRock(biz.id, { title: 'Launch', owner: 'owner', quarterStart: quarter });
    await expect(nodes.update(biz.id, { kind: 'personal' })).rejects.toThrow(/It has rocks, which a personal project does not keep/);
    const plain = await nodes.create({ name: 'Me-Plain' });
    await issues.create(plain.id, { title: 'Kept', horizon: 'long_term', raisedBy: 'owner' });
    expect((await nodes.update(plain.id, { kind: 'personal' })).kind).toBe('personal');
    expect((await nodes.update(plain.id, { kind: 'business' })).kind).toBe('business');
    await expect(traction.createGoal(plain.id, { title: 'g', owner: 'owner', targetDate: '2027-12-31' })).resolves.toMatchObject({ title: 'g' });
  });

  it('takes from the Project Manager only what it keeps', async () => {
    const me = await nodes.create({ name: 'Me-Proposed', kind: 'personal' });
    await expect(proposals.propose(CHAT, me.id, '', [{ kind: 'goal', title: 'Run a marathon', owner: 'owner', targetDate: '2027-10-01' }])).rejects.toThrow(/no goals/);
    await expect(proposals.propose(CHAT, me.id, '', [{ kind: 'vision', content: { coreFocus: { purpose: 'x' } } }])).rejects.toThrow(/no vision/);
    const made = await proposals.propose(CHAT, me.id, '', [
      { kind: 'measurable', name: 'Long runs', unit: 'count', owner: 'owner' },
      { kind: 'issue', title: 'No time on weekdays', horizon: 'long_term' },
      { kind: 'todo', title: 'Buy shoes', owner: 'owner' },
    ]);
    expect(await proposals.apply(made.id, CHAT)).toMatchObject({ applied: 3 });
  });
});
