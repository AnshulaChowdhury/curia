// What the projects assistant proposes, against real Postgres (ADR-096): a proposal is tried out when made, applying makes
// every change or none, a stale proposal is refused, and one waits per chat. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import { EventBus } from '../../src/bus/bus.js';
import type { Logger } from '../../src/logger.js';
import { TaskRepo } from '../../src/db/task-repo.js';
import { NodeStore } from '../../src/ventures/node-store.js';
import { TractionStore } from '../../src/ventures/traction-store.js';
import { IssueStore } from '../../src/ventures/issue-store.js';
import { ScorecardStore } from '../../src/ventures/scorecard-store.js';
import { VentureProposalStore } from '../../src/ventures/assistant/proposal-store.js';
import { VentureError } from '../../src/ventures/venture-error.js';
import { VisionStore } from '../../src/ventures/vision-store.js';
import { ChatFileStore } from '../../src/chat-files/chat-file-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger: Logger = pino({ level: 'silent' });
const CHAT = 'chat-aaaaaaaa-0001';
const OTHER_CHAT = 'chat-aaaaaaaa-0002';

describeIf('projects: proposals from the assistant', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let traction: TractionStore;
  let issues: IssueStore;
  let scorecards: ScorecardStore;
  let proposals: VentureProposalStore;
  let taskRepo: TaskRepo;

  const wipe = async () => {
    await pool.query(`DELETE FROM tasks WHERE id IN (SELECT l.task_id FROM venture_task_links l JOIN venture_nodes n ON n.id = l.node_id WHERE n.name LIKE 'P-%')`);
    await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'P-%'`);
    await pool.query(`DELETE FROM chat_files WHERE conversation_id IN ($1, $2)`, [CHAT, OTHER_CHAT]);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    taskRepo = new TaskRepo(pool, new EventBus(logger), logger, 'UTC');
    nodes = new NodeStore(pool);
    traction = new TractionStore(pool, taskRepo, 'UTC');
    issues = new IssueStore(pool);
    scorecards = new ScorecardStore(pool, issues, 'UTC');
    proposals = new VentureProposalStore(pool, taskRepo, logger, 'UTC');
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const biz = (name: string) => nodes.create({ name: `P-${name}` });
  const counts = async (nodeId: string) => {
    const one = async (sql: string) => (await pool.query<{ n: number }>(sql, [nodeId])).rows[0]!.n;
    return {
      goals: await one('SELECT count(*)::int AS n FROM venture_goals WHERE node_id = $1'),
      rocks: await one('SELECT count(*)::int AS n FROM venture_rocks WHERE node_id = $1'),
      tasks: await one('SELECT count(*)::int AS n FROM venture_task_links WHERE node_id = $1'),
      issues: await one('SELECT count(*)::int AS n FROM venture_issues WHERE node_id = $1'),
      measurables: await one('SELECT count(*)::int AS n FROM venture_measurables WHERE node_id = $1'),
    };
  };
  const quarter = async (nodeId: string) => (await traction.traction(nodeId)).quarter.start;

  const everything = async (nodeId: string) => [
    { kind: 'goal', ref: 'g', title: 'Reach steady monthly sales', owner: 'owner', targetDate: '2027-12-31' },
    { kind: 'rock', ref: 'r', title: 'Launch the new price list', owner: 'owner', quarterStart: await quarter(nodeId), goalRef: 'g' },
    { kind: 'task', title: 'Draft the price list', owner: 'curia', rockRef: 'r' },
    { kind: 'task', title: 'Agree the goal with the team', owner: 'owner', goalRef: 'g' },
    { kind: 'todo', title: 'Book the printer', owner: 'owner' },
    { kind: 'issue', title: 'Deliveries keep running late', horizon: 'short_term', detail: 'Three this month' },
    { kind: 'measurable', name: 'Orders shipped', unit: 'count', owner: 'owner' },
  ];

  it('holds a proposal without changing the plan, and applies every change in it, in order, when the owner says yes', async () => {
    const b = await biz('Apply');
    const made = await proposals.propose(CHAT, b.id, 'A first quarter', await everything(b.id));
    expect(made).toMatchObject({ changes: 7, business: 'P-Apply' });
    expect(await counts(b.id)).toEqual({ goals: 0, rocks: 0, tasks: 0, issues: 0, measurables: 0 });

    const waiting = await proposals.pending(CHAT);
    expect(waiting).toMatchObject({ id: made.id, nodeId: b.id, business: 'P-Apply', summary: 'A first quarter' });
    expect(waiting!.changes.map(c => c.kind)).toEqual(['goal', 'rock', 'task', 'task', 'todo', 'issue', 'measurable']);

    expect(await proposals.apply(made.id, CHAT)).toEqual({ applied: 7, business: 'P-Apply', filed: 0 });
    expect(await counts(b.id)).toEqual({ goals: 1, rocks: 1, tasks: 3, issues: 1, measurables: 1 });
    const plan = await traction.traction(b.id);
    expect(plan.rocks[0]!.goalId).toBe(plan.goals[0]!.id);
    expect(plan.tasks.map(t => t.title).sort()).toEqual(['Agree the goal with the team', 'Draft the price list']);
    expect((await issues.list(b.id))[0]).toMatchObject({ raisedBy: 'curia', source: 'manual' });
    // Tasks made from a proposal are manual-only like any other: nothing wakes them (ADR-086).
    const flags = await pool.query<{ manual_only: boolean }>(`SELECT t.manual_only FROM tasks t JOIN venture_task_links l ON l.task_id = t.id WHERE l.node_id = $1`, [b.id]);
    expect(flags.rows).toHaveLength(3);
    expect(flags.rows.every(r => r.manual_only)).toBe(true);
    expect(await proposals.pending(CHAT)).toBeNull();
    // A second press finds nothing waiting and changes nothing more.
    await expect(proposals.apply(made.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
    expect((await counts(b.id)).goals).toBe(1);
  });

  it('refuses a proposal that cannot be applied, when it is made, and keeps nothing', async () => {
    const b = await biz('Dry');
    const bad = [{ kind: 'goal', title: 'Fine', owner: 'owner', targetDate: '2027-12-31' }, { kind: 'todo', title: '', owner: 'owner' }];
    await expect(proposals.propose(CHAT, b.id, '', bad)).rejects.toBeInstanceOf(VentureError);
    expect(await counts(b.id)).toEqual({ goals: 0, rocks: 0, tasks: 0, issues: 0, measurables: 0 });
    expect(await proposals.pending(CHAT)).toBeNull();
    const rows = await pool.query(`SELECT 1 FROM tasks WHERE title = 'Fine'`);
    expect(rows.rowCount).toBe(0);
  });

  it('says which change was refused when it is tried out', async () => {
    const b = await biz('Which');
    const bad = [{ kind: 'todo', title: 'Fine', owner: 'owner' }, { kind: 'measurable', name: 'Sales', unit: 'USD', owner: 'owner' }];
    await expect(proposals.propose(CHAT, b.id, '', bad)).rejects.toThrow(/^Change 2 \(measurable\): unit must be one of/);
  });
  it('trying a proposal out leaves nothing behind: no goal, no task, no event', async () => {
    const b = await biz('Nothing');
    const announce = vi.spyOn(taskRepo, 'announceManualTask');
    await proposals.propose(CHAT, b.id, '', [{ kind: 'goal', title: 'A', owner: 'owner', targetDate: '2027-12-31' }, { kind: 'todo', title: 'B', owner: 'owner' }]);
    expect(await counts(b.id)).toEqual({ goals: 0, rocks: 0, tasks: 0, issues: 0, measurables: 0 });
    expect(announce).not.toHaveBeenCalled();
    const [{ id }] = [(await pool.query<{ id: string }>(`SELECT id FROM venture_proposals WHERE conversation_id = $1`, [CHAT])).rows[0]!];
    await proposals.apply(id, CHAT);
    expect(announce).toHaveBeenCalledTimes(1);
    announce.mockRestore();
  });

  it('makes none of the changes when one fails at apply time', async () => {
    const b = await biz('Stale');
    const goal = await traction.createGoal(b.id, { title: 'Existing', owner: 'owner', targetDate: '2027-12-31' });
    const made = await proposals.propose(CHAT, b.id, '', [
      { kind: 'todo', title: 'First', owner: 'owner' },
      { kind: 'task', title: 'Under the goal', owner: 'owner', goalId: goal.id },
      { kind: 'issue', title: 'Something', owner: 'owner', horizon: 'short_term' },
    ]);
    // Between the card and the yes, the goal is put away: the task under it can no longer be made.
    await traction.updateGoal(goal.id, { status: 'dropped' });
    await expect(proposals.apply(made.id, CHAT)).rejects.toMatchObject({ kind: 'conflict', message: expect.stringContaining('Nothing was changed') });
    expect(await counts(b.id)).toEqual({ goals: 1, rocks: 0, tasks: 0, issues: 0, measurables: 0 });
    // It is still waiting, so the owner can discard it.
    expect(await proposals.pending(CHAT)).not.toBeNull();
    await proposals.discard(made.id, CHAT);
    expect(await proposals.pending(CHAT)).toBeNull();
    await expect(proposals.discard(made.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('refuses to apply to a business that has been archived since', async () => {
    const b = await biz('Archived');
    const made = await proposals.propose(CHAT, b.id, '', [{ kind: 'todo', title: 'Later', owner: 'owner' }]);
    await nodes.archive(b.id);
    await expect(proposals.apply(made.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
    expect(await counts(b.id)).toMatchObject({ tasks: 0 });
  });

  it('keeps one proposal per chat, and answers only in the chat it was made in', async () => {
    const b = await biz('Chats');
    const first = await proposals.propose(CHAT, b.id, 'first', [{ kind: 'todo', title: 'One', owner: 'owner' }]);
    const second = await proposals.propose(CHAT, b.id, 'second', [{ kind: 'todo', title: 'Two', owner: 'owner' }]);
    expect((await proposals.pending(CHAT))!.id).toBe(second.id);
    await expect(proposals.apply(first.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
    await expect(proposals.apply(second.id, OTHER_CHAT)).rejects.toMatchObject({ kind: 'conflict' });
    expect(await proposals.pending(OTHER_CHAT)).toBeNull();
    await proposals.apply(second.id, CHAT);
    expect((await traction.todos(b.id)).map(t => t.title)).toEqual(['Two']);
  });

  it('will not put a task under a goal or rock of another business', async () => {
    const mine = await biz('Mine');
    const theirs = await biz('Theirs');
    const goal = await traction.createGoal(theirs.id, { title: 'Theirs', owner: 'owner', targetDate: '2027-12-31' });
    await expect(proposals.propose(CHAT, mine.id, '', [{ kind: 'task', title: 'Sneaky', owner: 'owner', goalId: goal.id }])).rejects.toThrow(/another business/);
  });

  it('rejects unknown kinds, a ref used before it is made, and too many changes', async () => {
    const b = await biz('Shapes');
    await expect(proposals.propose(CHAT, b.id, '', [{ kind: 'adopt-vision', title: 'x' }])).rejects.toThrow(/kind must be one of/);
    await expect(proposals.propose(CHAT, b.id, '', [{ kind: 'task', title: 'x', owner: 'owner', rockRef: 'later' }, { kind: 'rock', ref: 'later', title: 'y', owner: 'owner', quarterStart: '2027-01-01' }])).rejects.toThrow(/proposed earlier/);
    await expect(proposals.propose(CHAT, b.id, '', Array.from({ length: 61 }, () => ({ kind: 'todo', title: 't', owner: 'owner' })))).rejects.toThrow(/at most 60/);
    expect(scorecards).toBeDefined();
  });

  describe('from a business plan and pro forma attached in the chat (ADR-097)', () => {
    const attach = async (name: string, text: string, chat = CHAT) => (await new ChatFileStore(pool, logger).add(chat, name, Buffer.from(text))).file.id;
    const vision = () => new VisionStore(pool);

    it('fills the vision\'s draft, never adopting it, and keeps what the owner already wrote', async () => {
      const b = await biz('Vision');
      const v = vision();
      const current = await v.saveDraft(b.id, { coreFocus: { purpose: 'Owner words', niche: '' } }, null);
      await v.adopt(b.id, current.revision);
      const plan = await attach('plan.md', '# Plan\nVision');
      const made = await proposals.propose(CHAT, b.id, 'From the plan', [
        { kind: 'vision', source: 'plan.md', content: { coreFocus: { purpose: 'Plan words', niche: 'Specialty coffee' }, oneYear: { byDate: '2027-12-31' } } },
      ], [{ fileId: plan, kind: 'business_plan' }]);
      expect((await v.get(b.id)).draft).toBeNull();
      const waiting = await proposals.pending(CHAT);
      expect(waiting).toMatchObject({ openChoices: 0, sourceFiles: [{ fileId: plan, kind: 'business_plan', filename: 'plan.md' }] });
      expect(waiting!.changes[0]).toMatchObject({ kind: 'vision', title: 'Vision draft', source: 'plan.md' });
      await proposals.apply(made.id, CHAT);
      const after = await v.get(b.id);
      expect(after.current!.content.coreFocus.purpose).toBe('Owner words');
      expect(after.draft!.content.coreFocus).toEqual({ purpose: 'Owner words', niche: 'Specialty coffee' });
      expect(after.draft!.content.oneYear.byDate).toBe('2027-12-31');
    });

    it('cannot be applied while the files disagree, until the owner settles it or unticks it', async () => {
      const b = await biz('Choice');
      const plan = await attach('plan.md', '# Plan\nYear 1 revenue $3M');
      const model = await attach('model.md', '# Pro forma\nYear 1 revenue $2.4M');
      const made = await proposals.propose(CHAT, b.id, '', [
        { kind: 'measurable', name: 'Revenue', unit: 'currency', currency: 'USD', owner: 'owner', source: 'both files',
          choices: { target: [{ value: 57692, source: 'plan.md: $3M a year / 52' }, { value: 46154, source: 'model.md: $2.4M a year / 52' }] },
          period: 'yearly', derived: 'yearly figure / 52' },
      ], [{ fileId: plan, kind: 'business_plan' }, { fileId: model, kind: 'pro_forma' }]);
      expect(made.openChoices).toBe(1);
      expect((await proposals.pending(CHAT))!.changes[0]!.choices).toEqual([{ field: 'target', options: expect.any(Array) }]);
      await expect(proposals.apply(made.id, CHAT)).rejects.toMatchObject({ kind: 'conflict', message: expect.stringMatching(/1 question is still open/) });
      expect((await counts(b.id)).measurables).toBe(0);
      expect(await proposals.pending(CHAT)).not.toBeNull();
    });

    it('refuses files not attached to this chat, a figure without its source, and marks its issues as an import', async () => {
      const b = await biz('Files');
      const elsewhere = await attach('other.md', '# Other', OTHER_CHAT);
      await expect(proposals.propose(CHAT, b.id, '', [{ kind: 'issue', title: 'x', horizon: 'long_term' }], [{ fileId: elsewhere, kind: 'other' }]))
        .rejects.toThrow(/no such file is attached to this chat/);
      const plan = await attach('plan.md', '# Plan\nRisk: rent');
      await expect(proposals.propose(CHAT, b.id, '', [{ kind: 'measurable', name: 'Sites', unit: 'count', owner: 'owner', target: 3 }], [{ fileId: plan, kind: 'business_plan' }]))
        .rejects.toThrow(/give its source/);
      const made = await proposals.propose(CHAT, b.id, '', [{ kind: 'issue', title: 'Rent is rising', horizon: 'long_term', source: 'plan.md' }], [{ fileId: plan, kind: 'business_plan' }]);
      await proposals.apply(made.id, CHAT);
      expect((await issues.list(b.id))[0]).toMatchObject({ source: 'import', sourceRef: made.id, raisedBy: 'curia' });
    });
  });

  describe('reviewed on the card by the owner', () => {
    const attach = async (name: string, text: string) => (await new ChatFileStore(pool, logger).add(CHAT, name, Buffer.from(text))).file.id;
    const filedTo = async (nodeId: string) => (await pool.query<{ filename: string; kind: string; uploaded_from: string }>(
      'SELECT filename, kind, uploaded_from FROM venture_files WHERE node_id = $1 ORDER BY filename', [nodeId])).rows;
    afterAll(async () => { await pool.query(`DELETE FROM venture_files WHERE node_id IN (SELECT id FROM venture_nodes WHERE name LIKE 'P-%')`); });

    it('settles a choice between the files, then applies it and keeps the files with the business', async () => {
      const b = await biz('Settle');
      const plan = await attach('plan.md', '# Plan\nRevenue $3M');
      const model = await attach('model.md', '# Model\nRevenue $2.4M');
      const made = await proposals.propose(CHAT, b.id, '', [
        { kind: 'measurable', name: 'Weekly revenue', unit: 'currency', currency: 'USD', owner: 'owner', source: 'both',
          choices: { target: [{ value: 57692, source: 'plan.md' }, { value: 46154, source: 'model.md' }] } },
      ], [{ fileId: plan, kind: 'business_plan' }, { fileId: model, kind: 'other' }]);
      await expect(proposals.revise(made.id, CHAT, { settle: { 0: { target: { option: 7 } } } })).rejects.toThrow(/Choose one of the options/);
      const { proposal } = await proposals.revise(made.id, CHAT, { settle: { 0: { target: { option: 1 } } }, fileKinds: { [model]: 'pro_forma' } });
      expect(proposal.openChoices).toBe(0);
      expect(proposal.changes[0]).toMatchObject({ settled: [{ field: 'target', value: 46154, source: 'model.md' }], editable: { target: 46154 } });
      expect(proposal.sourceFiles.map(f => f.kind)).toEqual(['business_plan', 'pro_forma']);
      expect(await proposals.apply(made.id, CHAT)).toEqual({ applied: 1, business: 'P-Settle', filed: 2 });
      const card = await scorecards.scorecard(b.id);
      expect(card.rows[0]).toMatchObject({ name: 'Weekly revenue', target: 46154 });
      expect(await filedTo(b.id)).toEqual([
        { filename: 'model.md', kind: 'pro_forma', uploaded_from: 'chat' },
        { filename: 'plan.md', kind: 'business_plan', uploaded_from: 'chat' },
      ]);
      expect((await new ChatFileStore(pool, logger).list(CHAT))).toEqual([]);
    });

    it('unticks a goal with the rocks under it, makes only what is ticked, and refuses to tick a rock without its goal', async () => {
      const b = await biz('Untick');
      const made = await proposals.propose(CHAT, b.id, '', await everything(b.id));
      const { proposal, alsoUnticked } = await proposals.revise(made.id, CHAT, { exclude: ['0'] });
      expect(alsoUnticked.sort()).toEqual(['1', '2', '3']);
      expect(proposal.changes.filter(c => c.excluded).map(c => c.key)).toEqual(['0', '1', '2', '3']);
      await expect(proposals.revise(made.id, CHAT, { include: ['1'] })).rejects.toThrow(/Tick its goal/);
      expect(await proposals.apply(made.id, CHAT)).toMatchObject({ applied: 3 });
      expect(await counts(b.id)).toEqual({ goals: 0, rocks: 0, tasks: 1, issues: 1, measurables: 1 });
    });

    it('takes the owner\'s edits only when they can still be made, and never an edit to a field the files disagree on', async () => {
      const b = await biz('Edit');
      const made = await proposals.propose(CHAT, b.id, '', [{ kind: 'todo', title: 'Book the printer', owner: 'owner' }]);
      const { proposal } = await proposals.revise(made.id, CHAT, { edits: { 0: { title: 'Book the printer for March' } } });
      expect(proposal.changes[0]!.title).toBe('Book the printer for March');
      await expect(proposals.revise(made.id, CHAT, { edits: { 0: { title: '' } } })).rejects.toBeInstanceOf(VentureError);
      await expect(proposals.revise(made.id, CHAT, { edits: { 0: { owner: 'curia' } } })).rejects.toThrow(/cannot be changed here/);
      expect((await proposals.pending(CHAT))!.changes[0]!.title).toBe('Book the printer for March');
    });

    it('keeps the files with the business without applying anything, and not twice', async () => {
      const b = await biz('SaveFiles');
      const plan = await attach('plan.md', '# Plan\nRisk');
      const made = await proposals.propose(CHAT, b.id, '', [{ kind: 'issue', title: 'Rent', horizon: 'long_term', source: 'plan.md' }], [{ fileId: plan, kind: 'business_plan' }]);
      expect(await proposals.saveFiles(made.id, CHAT)).toEqual({ filed: 1, alreadyThere: 0, business: 'P-SaveFiles' });
      expect(await proposals.saveFiles(made.id, CHAT)).toEqual({ filed: 0, alreadyThere: 1, business: 'P-SaveFiles' });
      expect((await counts(b.id)).issues).toBe(0);
      expect(await proposals.pending(CHAT)).not.toBeNull();
      expect(await proposals.apply(made.id, CHAT)).toMatchObject({ applied: 1, filed: 0 });
      expect(await filedTo(b.id)).toHaveLength(1);
    });
  });

  describe('a pro forma read from an uploaded one (ADR-099)', () => {
    const attach = async (name: string, text: string) => (await new ChatFileStore(pool, logger).add(CHAT, name, Buffer.from(text))).file.id;
    const assumptions = { startMonth: '2027-01', years: 3, revenue: [{ name: 'Coffee', unitsPerMonth: 1000, unitPrice: 5 }] };
    const targets = [1, 2, 3].map(year => ({ metric: 'revenue', year, value: 60000, source: `model.csv B${year + 1}` }));

    it('must bring the file\'s totals for every year, and comes back checked against them', async () => {
      const b = await biz('ProForma');
      const model = await attach('model.csv', 'year,revenue\n1,60000\n2,60000\n3,70000\n');
      await expect(proposals.propose(CHAT, b.id, '', [{ kind: 'pro_forma', assumptions, targets: targets.slice(0, 2) }], [{ fileId: model, kind: 'pro_forma' }]))
        .rejects.toThrow(/give its totals as targets for every year \(missing year 3\)/);
      const off = [...targets.slice(0, 2), { metric: 'revenue', year: 3, value: 70000, source: 'model.csv B4' }];
      const made = await proposals.propose(CHAT, b.id, '', [{ kind: 'pro_forma', assumptions, targets: off }], [{ fileId: model, kind: 'pro_forma' }]);
      expect(made.calibration).toMatchObject({ matched: 2, off: 1 });
      expect((await proposals.pending(CHAT))!.changes[0]!.calibration).toMatchObject({ off: 1 });
      expect(await proposals.apply(made.id, CHAT)).toMatchObject({ applied: 1, filed: 1 });
      const { rows } = await pool.query<{ status: string; origin: string; targets: unknown[] }>('SELECT status, origin, targets FROM venture_pro_forma_versions WHERE node_id = $1', [b.id]);
      expect(rows).toEqual([{ status: 'draft', origin: 'Read from model.csv by the Project Manager', targets: expect.any(Array) }]);
      expect(rows[0]!.targets).toHaveLength(3);
    });

    it('replaces a draft being written, and is refused for a personal project', async () => {
      const b = await biz('ProFormaAgain');
      const first = await proposals.propose(CHAT, b.id, '', [{ kind: 'pro_forma', assumptions }]);
      await proposals.apply(first.id, CHAT);
      const second = await proposals.propose(CHAT, b.id, '', [{ kind: 'pro_forma', assumptions: { ...assumptions, years: 5 } }]);
      await proposals.apply(second.id, CHAT);
      const { rows } = await pool.query<{ status: string; years: number; revision: number }>(`SELECT status, (assumptions->>'years')::int AS years, revision FROM venture_pro_forma_versions WHERE node_id = $1`, [b.id]);
      expect(rows).toEqual([{ status: 'draft', years: 5, revision: 2 }]);
      const me = await nodes.create({ name: 'P-Me', kind: 'personal' });
      await expect(proposals.propose(CHAT, me.id, '', [{ kind: 'pro_forma', assumptions }])).rejects.toThrow(/A personal project has no pro forma/);
    });
  });
});
