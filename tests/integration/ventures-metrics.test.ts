// Data sources behind the scorecard against real Postgres (ADR-092): pulling a measurable from a source, what a run keeps, the
// owner's number winning, roll-ups counting only finished weeks, the one-run lock, backoff and a failed run leaving numbers
// alone. A fake connector stands in for QuickBooks. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import pg from 'pg';
import { NodeStore } from '../../src/ventures/node-store.js';
import { IssueStore } from '../../src/ventures/issue-store.js';
import { ScorecardStore } from '../../src/ventures/scorecard-store.js';
import { MetricStore, STALE_RUN_MS } from '../../src/ventures/metrics/metric-store.js';
import { MetricRunner, TRAILING_WEEKS, backoffMs } from '../../src/ventures/metrics/metric-runner.js';
import type { CollectContext, CollectRequest, MetricConnector, Point } from '../../src/ventures/metrics/connector.js';
import { QUICKBOOKS_MEASURES } from '../../src/ventures/metrics/quickbooks.js';
import { shiftWeeks } from '../../src/ventures/weeks.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

describeIf('projects: data sources', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let metrics: MetricStore;
  let card: ScorecardStore;
  let now: string;
  /** What the fake source says: a number per week, or a function. */
  let say: (week: string, r: CollectRequest, ctx: CollectContext) => Point['value'] | 'fail';
  let seen: { weeks: string[]; requests: CollectRequest[] }[] = [];
  let hold: Promise<void> | null = null;

  const fake: MetricConnector = {
    kind: 'quickbooks',
    measures: () => QUICKBOOKS_MEASURES,
    discover: async () => ({ connected: true, message: null, currency: 'CAD', choices: { location: [], class: [] } }),
    validate: (_k, params) => (params as Record<string, string> | undefined) ?? {},
    collect: async (requests, weeks, ctx) => {
      seen.push({ weeks, requests });
      if (hold) await hold;
      for (const week of weeks) {
        const points: Point[] = requests.flatMap((r): Point[] => {
          const v = say(week, r, ctx);
          if (v === 'fail') throw new Error('QuickBooks said no');
          const open = week === weeks[weeks.length - 1];
          return [{ measurableId: r.measurableId, week, value: v, state: v === null ? 'missing' : open ? 'partial' : 'ok', provisional: false }];
        });
        await ctx.emit(points);
      }
    },
  };

  const wipe = async () => {
    for (let pass = 0; pass < 5; pass += 1) {
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'N-%' AND id NOT IN (SELECT parent_id FROM venture_nodes WHERE parent_id IS NOT NULL)`);
    }
    await pool.query('DELETE FROM venture_metric_sources');
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    nodes = new NodeStore(pool);
    metrics = new MetricStore(pool);
    metrics.useConnectors(new Map([['quickbooks', fake]]));
    card = new ScorecardStore(pool, new IssueStore(pool), 'UTC', metrics);
  });
  beforeEach(async () => {
    await wipe();
    seen = [];
    hold = null;
    say = () => 100;
    now = (await card.scorecard((await nodes.create({ name: 'N-Clock' })).id)).currentWeek;
  });
  afterAll(async () => { await wipe(); await pool.end(); });

  const runner = () => new MetricRunner({ store: metrics, connectors: new Map([['quickbooks', fake]]), logger, timezone: 'UTC' });
  const biz = (name: string) => nodes.create({ name: `N-${name}` });
  const week = (back = 0) => shiftWeeks(now, -back);
  const setup = async (name = 'Shop') => {
    const b = await biz(name);
    const source = (await metrics.sources())[0] ?? await metrics.createSource({ kind: 'quickbooks' });
    const m = await card.createMeasurable(b.id, { name: 'Revenue', unit: 'currency', currency: 'cad', owner: 'curia', target: 50, source: { sourceId: source.id, measureKey: 'revenue', params: { location: '12' } } });
    return { b, source, m };
  };
  const cell = async (nodeId: string, w: string, name = 'Revenue') => (await card.scorecard(nodeId)).rows.find(r => r.name === name)!.cells[w]!;

  describe('a source', () => {
    it('is set up once, switched on and off, and renamed', async () => {
      const s = await metrics.createSource({ kind: 'quickbooks' });
      expect(s).toMatchObject({ kind: 'quickbooks', name: 'QuickBooks', enabled: true, measurables: 0, lastSuccessAt: null });
      await expect(metrics.createSource({ kind: 'quickbooks' })).rejects.toThrow('already a source');
      await expect(metrics.createSource({ kind: 'sheets' })).rejects.toThrow('kind must be');
      expect(await metrics.updateSource(s.id, { enabled: false, name: 'The books' })).toMatchObject({ enabled: false, name: 'The books' });
      await expect(metrics.updateSource(s.id, { enabled: 'yes' })).rejects.toThrow('true or false');
      expect(await metrics.due()).toEqual([]);
      expect((await metrics.updateSource(s.id, { enabled: true })).enabled).toBe(true);
      expect((await metrics.due()).map(d => d.id)).toEqual([s.id]);
    });
  });

  describe('a measurable pulled from a source', () => {
    it('takes its unit and way of adding up from the measure, and keeps the choices that pick the part of the books', async () => {
      const { m } = await setup();
      expect(m).toMatchObject({ sourceKind: 'connector', unit: 'currency', currency: 'CAD', summable: true, timeAgg: 'sum', source: { measureKey: 'revenue', params: { location: '12' } } });
      const s = await metrics.source(m.source!.sourceId);
      expect(s.measurables).toBe(1);
    });

    it('is refused for a source or measure that is not there, in the wrong unit, or beside members', async () => {
      const b = await biz('Shop');
      const s = await metrics.createSource({ kind: 'quickbooks' });
      const base = { name: 'X', owner: 'owner', unit: 'currency', currency: 'CAD' };
      await expect(card.createMeasurable(b.id, { ...base, source: { sourceId: '11111111-1111-4111-8111-111111111111', measureKey: 'revenue' } })).rejects.toThrow('No such source');
      await expect(card.createMeasurable(b.id, { ...base, source: { sourceId: s.id, measureKey: 'headcount' } })).rejects.toThrow('does not offer');
      await expect(card.createMeasurable(b.id, { ...base, unit: 'count', currency: undefined, source: { sourceId: s.id, measureKey: 'revenue' } })).rejects.toThrow('in currency');
      await expect(card.createMeasurable(b.id, { ...base, memberIds: [], source: { sourceId: s.id, measureKey: 'revenue' } })).rejects.toThrow('not both');
      await expect(card.createMeasurable(b.id, { ...base, source: 'revenue' })).rejects.toThrow('source must be');
      await expect(new ScorecardStore(pool, new IssueStore(pool), 'UTC').createMeasurable(b.id, { ...base, source: { sourceId: s.id, measureKey: 'revenue' } })).rejects.toThrow('No data source');
    });

    it('cannot change the unit or how it adds up over time, only its words, target and owner', async () => {
      const { m } = await setup();
      await expect(card.updateMeasurable(m.id, { unit: 'count' })).rejects.toThrow('comes from its source');
      await expect(card.updateMeasurable(m.id, { timeAgg: 'avg' })).rejects.toThrow('comes from its source');
      expect(await card.updateMeasurable(m.id, { name: 'Sales', target: 75, owner: 'owner' })).toMatchObject({ name: 'Sales', target: 75, owner: 'owner' });
    });
  });

  describe('a run', () => {
    it('reads the trailing weeks, keeps what each said, and marks the week still open as partial', async () => {
      const { b, source } = await setup();
      say = (w) => (w === week() ? 30 : 100);
      await runner().runNow(source.id, 'schedule');
      expect(seen[0]!.weeks).toHaveLength(TRAILING_WEEKS);
      expect(seen[0]!.weeks[TRAILING_WEEKS - 1]).toBe(week());
      const done = await cell(b.id, week(1));
      expect(done).toMatchObject({ value: 100, entered: false, onTrack: true, pulled: { value: 100, state: 'ok' } });
      expect(await cell(b.id, week())).toMatchObject({ value: 30, onTrack: false, pulled: { value: 30, state: 'partial' } });
      const [last] = await metrics.runs(source.id);
      expect(last).toMatchObject({ status: 'ok', trigger: 'schedule', measurables: 1, pointsWritten: TRAILING_WEEKS });
      expect(await metrics.source(source.id)).toMatchObject({ lastError: null, consecutiveFailures: 0 });
    });

    it('shows a missing week as missing, never zero', async () => {
      const { b, source } = await setup();
      say = () => null;
      await runner().runNow(source.id, 'manual');
      expect(await cell(b.id, week(1))).toMatchObject({ value: null, entered: false, onTrack: null, pulled: { value: null, state: 'missing' } });
    });

    it('never overwrites a number the owner typed, and clearing it brings the source\'s back', async () => {
      const { b, m, source } = await setup();
      await card.setValue(m.id, week(1), 999);
      await runner().runNow(source.id, 'manual');
      expect(await cell(b.id, week(1))).toMatchObject({ value: 999, entered: true, pulled: { value: 100, state: 'ok' } });
      say = () => 250;
      await runner().runNow(source.id, 'manual');
      expect(await cell(b.id, week(1))).toMatchObject({ value: 999, entered: true, pulled: { value: 250 } });
      expect(await card.setValue(m.id, week(1), null)).toMatchObject({ value: 250, entered: false, pulled: { value: 250, state: 'ok' } });
      expect(await cell(b.id, week(1))).toMatchObject({ value: 250, entered: false });
    });

    it('keeps the target a finished week was first read against', async () => {
      const { b, m, source } = await setup();
      await runner().runNow(source.id, 'manual');
      await card.updateMeasurable(m.id, { target: 500 });
      await runner().runNow(source.id, 'manual');
      // Both runs saw a target of 50 for a finished week; neither marks it provisional here, so the first target stays.
      expect((await cell(b.id, week(2))).onTrack).toBe(true);
    });

    it('a run that fails leaves every number where it was, records why, and backs off', async () => {
      const { b, source } = await setup();
      await runner().runNow(source.id, 'manual');
      say = (w) => (w === week(3) ? 'fail' : 7);
      await runner().runNow(source.id, 'schedule');
      // The weeks read before the failure are kept as handed over; later weeks keep what they had.
      expect((await cell(b.id, week(1))).value).toBe(100);
      const s = await metrics.source(source.id);
      expect(s).toMatchObject({ lastError: 'QuickBooks said no', consecutiveFailures: 1 });
      expect(Date.parse(s.nextAttemptAt)).toBeGreaterThan(Date.now() + 30 * 60_000);
      expect((await metrics.runs(source.id))[0]).toMatchObject({ status: 'failed', error: 'QuickBooks said no' });
      expect(await metrics.due()).toEqual([]);
    });

    it('backs off one hour, two, four, up to a day', () => {
      expect([1, 2, 3, 4, 5, 6].map(backoffMs).map(ms => ms / 3_600_000)).toEqual([1, 2, 4, 8, 16, 24]);
    });

    it('lets one run of a source work at a time, and takes over from one that stopped moving', async () => {
      const { source } = await setup();
      let release!: () => void;
      hold = new Promise<void>(r => { release = r; });
      const first = await runner().startRun(source.id, 'manual');
      expect(first).toMatchObject({ status: 'running' });
      expect(await runner().startRun(source.id, 'manual')).toBeNull();
      // A run that has not moved for longer than the limit is given up on, so a crash cannot block the source for good.
      await pool.query(`UPDATE venture_metric_runs SET heartbeat_at = now() - ($1::int * interval '1 millisecond') WHERE id = $2`, [STALE_RUN_MS + 1000, first!.id]);
      hold = null;
      const second = await runner().startRun(source.id, 'manual');
      expect(second).not.toBeNull();
      release();
      await runner().stop();
      const statuses = (await metrics.runs(source.id)).map(r => r.status);
      expect(statuses).toContain('expired');
    });

    it('a backfill reads as many weeks as asked, up to what the scorecard keeps', async () => {
      const { b, source } = await setup();
      await runner().runNow(source.id, 'backfill', 20);
      expect(seen[0]!.weeks).toHaveLength(20);
      expect((await card.scorecard(b.id, 20)).rows[0]!.cells[week(19)]!.value).toBe(100);
      await expect(runner().runNow(source.id, 'backfill', 105)).rejects.toThrow('from 1 to 104');
      await expect(runner().runNow(source.id, 'backfill', 0)).rejects.toThrow('from 1 to 104');
    });

    it('skips archived measurables and archived businesses, and a source with nothing to fill still succeeds', async () => {
      const { b, m, source } = await setup();
      await card.archiveMeasurable(m.id);
      await runner().runNow(source.id, 'manual');
      expect(seen).toHaveLength(0);
      expect((await metrics.runs(source.id))[0]).toMatchObject({ status: 'ok', measurables: 0, pointsWritten: 0 });
      await card.restoreMeasurable(m.id);
      await nodes.archive(b.id);
      await runner().runNow(source.id, 'manual');
      expect(seen).toHaveLength(0);
    });

    it('the schedule runs only sources that are due, and pushes the next try a day on after a success', async () => {
      const { source } = await setup();
      await runner().tick();
      expect(seen).toHaveLength(1);
      const after = await metrics.source(source.id);
      expect(Date.parse(after.nextAttemptAt)).toBeGreaterThan(Date.now() + 23 * 3_600_000);
      await runner().tick();
      expect(seen).toHaveLength(1);
    });
  });

  describe('roll-ups', () => {
    it('add up pulled and typed numbers together, and count a week still open for nothing', async () => {
      const parent = await biz('Parent');
      const kid = await nodes.create({ name: 'N-Kid', parentId: parent.id });
      const source = await metrics.createSource({ kind: 'quickbooks' });
      const pulled = await card.createMeasurable(kid.id, { name: 'Revenue', unit: 'currency', currency: 'CAD', owner: 'owner', source: { sourceId: source.id, measureKey: 'revenue' } });
      const typed = await card.createMeasurable(kid.id, { name: 'Other', unit: 'currency', currency: 'CAD', owner: 'owner' });
      const sum = await card.createMeasurable(parent.id, { name: 'All', unit: 'currency', currency: 'CAD', owner: 'owner', memberIds: [pulled.id, typed.id] });
      say = () => 100;
      await runner().runNow(source.id, 'manual');
      await card.setValue(typed.id, week(1), 5);
      await card.setValue(typed.id, week(), 5);
      const all = (await card.scorecard(parent.id)).rows.find(r => r.id === sum.id)!;
      expect(all.cells[week(1)]).toMatchObject({ value: 105, reported: { have: 2, total: 2 } });
      // This week the source's number is partial: not counted, so the roll-up says one of two reported and shows no total.
      expect(all.cells[week()]).toMatchObject({ value: null, reported: { have: 1, total: 2 } });
      // The owner typing the open week's number settles it.
      await card.setValue(pulled.id, week(), 40);
      expect((await card.scorecard(parent.id)).rows.find(r => r.id === sum.id)!.cells[week()]).toMatchObject({ value: 45, reported: { have: 2, total: 2 } });
    });
  });

  it('the database refuses a connector measurable without a source and a source measurable that is not a connector', async () => {
    const b = await biz('Shop');
    await expect(pool.query(`INSERT INTO venture_measurables (node_id, name, unit, owner, source_kind) VALUES ($1, 'x', 'count', 'owner', 'connector')`, [b.id])).rejects.toThrow();
    const s = await metrics.createSource({ kind: 'quickbooks' });
    await expect(pool.query(`INSERT INTO venture_measurables (node_id, name, unit, owner, source_kind, source_id, measure_key) VALUES ($1, 'y', 'count', 'owner', 'manual', $2, 'revenue')`, [b.id, s.id])).rejects.toThrow();
  });

  it('a source with pulled measurables cannot be deleted from under them', async () => {
    const { source } = await setup();
    await expect(pool.query('DELETE FROM venture_metric_sources WHERE id = $1', [source.id])).rejects.toThrow();
  });
});
