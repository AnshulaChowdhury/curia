// A business's weekly scorecard against real Postgres (ADR-089): measurables, the numbers typed in each week, targets that
// keep their history, roll-ups across the businesses below, and raising an issue about a missed week. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { NodeStore } from '../../src/ventures/node-store.js';
import { IssueStore } from '../../src/ventures/issue-store.js';
import { ScorecardStore, MAX_MEASURABLES } from '../../src/ventures/scorecard-store.js';
import { shiftWeeks } from '../../src/ventures/weeks.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

describeIf('projects: the weekly scorecard', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let issues: IssueStore;
  let card: ScorecardStore;
  let now: string; // the Monday of the current week

  const wipe = async () => {
    for (let pass = 0; pass < 5; pass += 1) {
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'N-%' AND id NOT IN (SELECT parent_id FROM venture_nodes WHERE parent_id IS NOT NULL)`);
    }
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    nodes = new NodeStore(pool);
    issues = new IssueStore(pool);
    card = new ScorecardStore(pool, issues, 'UTC');
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const biz = (name: string, extra: Record<string, unknown> = {}) => nodes.create({ name: `N-${name}`, ...extra });
  const sales = (nodeId: string, extra: Record<string, unknown> = {}) => card.createMeasurable(nodeId, { name: 'Sales', unit: 'currency', currency: 'cad', owner: 'owner', target: 1000, ...extra });
  const week = (back = 0) => shiftWeeks(now, -back);
  const row = async (nodeId: string, name: string) => (await card.scorecard(nodeId)).rows.find(r => r.name === name)!;
  beforeEach(async () => { now = (await card.scorecard((await biz('Clock')).id)).currentWeek; });

  describe('measurables', () => {
    it('are made with a unit, target and owner, and default to what suits the unit', async () => {
      const b = await biz('Shop');
      const money = await sales(b.id);
      const rate = await card.createMeasurable(b.id, { name: 'Margin', unit: 'percent', owner: 'curia', direction: 'between', target: 20, targetHigh: 30 });
      expect(money).toMatchObject({ unit: 'currency', currency: 'CAD', direction: 'at_least', target: 1000, summable: true, timeAgg: 'sum', sourceKind: 'manual', owner: 'owner' });
      expect(rate).toMatchObject({ unit: 'percent', currency: null, direction: 'between', target: 20, targetHigh: 30, summable: false, owner: 'curia' });
      expect((await card.scorecard(b.id)).rows.map(r => r.name)).toEqual(['Sales', 'Margin']);
    });

    it('are refused with no name, a unit or direction that is not one, a currency where none belongs, or a range the wrong way round', async () => {
      const b = await biz('Shop');
      await expect(card.createMeasurable(b.id, { name: '  ', unit: 'count', owner: 'owner' })).rejects.toThrow('Give the measurable a name');
      await expect(card.createMeasurable(b.id, { name: 'x', unit: 'dollars', owner: 'owner' })).rejects.toThrow('unit must be');
      await expect(card.createMeasurable(b.id, { name: 'x', unit: 'count', owner: 'owner', currency: 'CAD' })).rejects.toThrow('Only a money measurable');
      await expect(card.createMeasurable(b.id, { name: 'x', unit: 'currency', owner: 'owner' })).rejects.toThrow('three-letter code');
      await expect(card.createMeasurable(b.id, { name: 'x', unit: 'count', owner: 'owner', direction: 'sideways' })).rejects.toThrow('direction must be');
      await expect(card.createMeasurable(b.id, { name: 'x', unit: 'count', owner: 'owner', direction: 'between', target: 10, targetHigh: 5 })).rejects.toThrow('high target');
      await expect(card.createMeasurable(b.id, { name: 'x', unit: 'count', owner: 'owner', target: 'lots' })).rejects.toThrow('must be a number');
      await sales(b.id);
      await expect(sales(b.id)).rejects.toMatchObject({ kind: 'conflict' });
      await expect(card.createMeasurable(b.id, { name: 'sales', unit: 'count', owner: 'owner' })).rejects.toMatchObject({ kind: 'conflict' });
    });

    it('can be changed, archived and restored, and are capped', async () => {
      const b = await biz('Shop');
      const m = await sales(b.id);
      expect(await card.updateMeasurable(m.id, { name: 'Weekly sales', target: 2000, owner: 'curia', timeAgg: 'last' })).toMatchObject({ name: 'Weekly sales', target: 2000, owner: 'curia', timeAgg: 'last' });
      expect((await card.archiveMeasurable(m.id)).archivedAt).not.toBeNull();
      const again = await card.createMeasurable(b.id, { name: 'Weekly sales', unit: 'count', owner: 'owner' });
      await expect(card.restoreMeasurable(m.id)).rejects.toMatchObject({ kind: 'conflict' });
      await card.archiveMeasurable(again.id);
      expect((await card.restoreMeasurable(m.id)).archivedAt).toBeNull();
      const c = await biz('Busy');
      for (let i = 0; i < MAX_MEASURABLES; i += 1) await card.createMeasurable(c.id, { name: `m${i}`, unit: 'count', owner: 'owner' });
      await expect(card.createMeasurable(c.id, { name: 'one too many', unit: 'count', owner: 'owner' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(card.updateMeasurable('11111111-1111-4111-8111-111111111111', { name: 'x' })).rejects.toMatchObject({ kind: 'not_found' });
    });
  });

  describe('the numbers', () => {
    it('are typed in per week, shown oldest first, judged against the target, and cleared to leave the week missing', async () => {
      const b = await biz('Shop');
      const m = await sales(b.id);
      expect(await card.setValue(m.id, week(0), 1200)).toEqual({ value: 1200, entered: true, onTrack: true });
      expect(await card.setValue(m.id, week(1), 800.12345)).toMatchObject({ value: 800.1235, onTrack: false });
      expect(await card.setValue(m.id, week(2), 0)).toMatchObject({ value: 0, entered: true, onTrack: false });
      const view = await card.scorecard(b.id);
      expect(view.weeks).toHaveLength(13);
      expect(view.weeks.at(-1)).toBe(now);
      const cells = view.rows[0]!.cells;
      expect([cells[week(0)]!.value, cells[week(1)]!.value, cells[week(2)]!.value, cells[week(3)]!.value]).toEqual([1200, 800.1235, 0, null]);
      expect(cells[week(3)]).toEqual({ value: null, entered: false, onTrack: null });
      expect(await card.setValue(m.id, week(1), null)).toEqual({ value: null, entered: false, onTrack: null });
      expect((await row(b.id, 'Sales')).cells[week(1)]!.value).toBeNull();
      await expect(card.setValue(m.id, week(1), 'lots')).rejects.toThrow('must be a number');
      await expect(card.setValue(m.id, week(1), 1e13)).rejects.toThrow('must be a number');
    });

    it('go only to a Monday that has started and is not too long ago, on a measurable that is live and typed in', async () => {
      const b = await biz('Shop');
      const m = await sales(b.id);
      await expect(card.setValue(m.id, '2031-04-08', 1)).rejects.toThrow('Monday');
      await expect(card.setValue(m.id, shiftWeeks(now, 1), 1)).rejects.toThrow('has not started');
      await expect(card.setValue(m.id, shiftWeeks(now, -105), 1)).rejects.toThrow('104 weeks');
      await card.setValue(m.id, shiftWeeks(now, -104), 1);
      await card.archiveMeasurable(m.id);
      await expect(card.setValue(m.id, now, 1)).rejects.toThrow('Restore the measurable');
    });

    it('keep the target they were entered against when the target changes later', async () => {
      const b = await biz('Shop');
      const m = await sales(b.id);
      await card.setValue(m.id, week(1), 900); // misses 1000
      await card.updateMeasurable(m.id, { target: 500 });
      await card.setValue(m.id, week(0), 900); // meets 500
      const cells = (await row(b.id, 'Sales')).cells;
      expect([cells[week(1)]!.onTrack, cells[week(0)]!.onTrack]).toEqual([false, true]);
    });

    it('cannot change unit once they exist, and a bad week or ending is refused', async () => {
      const b = await biz('Shop');
      const m = await sales(b.id);
      expect((await card.updateMeasurable(m.id, { unit: 'count' })).unit).toBe('count');
      await card.setValue(m.id, week(0), 5);
      await expect(card.updateMeasurable(m.id, { unit: 'hours' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(card.scorecard(b.id, 0)).rejects.toThrow('weeks must be');
      await expect(card.scorecard(b.id, 13, '2031-04-08')).rejects.toThrow('Monday');
      await expect(card.scorecard(b.id, 13, shiftWeeks(now, 1))).rejects.toThrow('future');
      expect((await card.scorecard(b.id, 4, week(2))).weeks).toEqual([week(5), week(4), week(3), week(2)]);
    });
  });

  describe('roll-ups', () => {
    const family = async () => {
      const company = await biz('Holdings', { kind: 'company' });
      const shop = await biz('Shop', { parentId: company.id });
      const lab = await biz('Lab', { parentId: company.id });
      return { company, shop, lab, shopSales: await sales(shop.id), labSales: await sales(lab.id) };
    };

    it('add up the same measurable of the businesses below, and show a missing week as "n of m reported", never a partial total', async () => {
      const { company, shop, lab, shopSales, labSales } = await family();
      const total = await card.createMeasurable(company.id, { name: 'Group sales', unit: 'currency', currency: 'CAD', owner: 'owner', target: 3000, memberIds: [shopSales.id, labSales.id] });
      expect(total).toMatchObject({ sourceKind: 'rollup', summable: true });
      await card.setValue(shopSales.id, week(0), 1500);
      let cell = (await row(company.id, 'Group sales')).cells[week(0)]!;
      expect(cell).toEqual({ value: null, entered: false, reported: { have: 1, total: 2 }, onTrack: null });
      await card.setValue(labSales.id, week(0), 0);
      cell = (await row(company.id, 'Group sales')).cells[week(0)]!;
      expect(cell).toEqual({ value: 1500, entered: false, reported: { have: 2, total: 2 }, onTrack: false });
      await card.setValue(labSales.id, week(0), 1600.5);
      expect((await row(company.id, 'Group sales')).cells[week(0)]).toMatchObject({ value: 3100.5, onTrack: true });
      expect((await row(company.id, 'Group sales')).members.map(m => [m.nodeName, m.name])).toEqual([['N-Lab', 'Sales'], ['N-Shop', 'Sales']]);
      expect(shop.id).not.toBe(lab.id);
    });

    it('offer the summable measurables of the businesses below as what to add up, and nothing from outside', async () => {
      const { company, shopSales } = await family();
      const other = await biz('Elsewhere');
      await sales(other.id);
      await card.createMeasurable((await nodes.list()).find(n => n.name === 'N-Shop')!.id, { name: 'Margin', unit: 'percent', owner: 'owner' });
      const view = await card.scorecard(company.id);
      expect(view.candidates.map(c => `${c.nodeName}:${c.name}`)).toEqual(['N-Lab:Sales', 'N-Shop:Sales']);
      expect(view.candidates.map(c => c.id)).toContain(shopSales.id);
    });

    it('are refused members that are not below, in another unit, not summable, repeated or archived, or that loop back', async () => {
      const { company, shop, shopSales, labSales } = await family();
      const outside = await sales((await biz('Elsewhere')).id);
      const count = await card.createMeasurable(shop.id, { name: 'Orders', unit: 'count', owner: 'owner' });
      const margin = await card.createMeasurable(shop.id, { name: 'Margin', unit: 'percent', owner: 'owner' });
      const make = (memberIds: unknown) => card.createMeasurable(company.id, { name: `R${Math.random()}`, unit: 'currency', currency: 'CAD', owner: 'owner', memberIds });
      await expect(make([])).rejects.toThrow('at least one');
      await expect(make([outside.id])).rejects.toThrow('not in a business under this one');
      await expect(make([count.id])).rejects.toThrow('not in the same unit');
      await expect(make([shopSales.id, shopSales.id])).rejects.toThrow('only once');
      await expect(make(['nope'])).rejects.toThrow('measurable id');
      await expect(card.createMeasurable(company.id, { name: 'Pct', unit: 'percent', owner: 'owner', memberIds: [margin.id] })).rejects.toThrow('cannot be added to others');
      const gone = await sales((await biz('Gone', { parentId: company.id })).id);
      await card.archiveMeasurable(gone.id);
      await expect(make([gone.id])).rejects.toThrow('archived');
      // A roll-up must sit above what it adds up: one at the same business is refused, so no loop can be made.
      const group = await make([shopSales.id, labSales.id]);
      await expect(make([group.id])).rejects.toThrow('not in a business under this one');
      await expect(card.setMembers(group.id, [group.id])).rejects.toThrow('not in a business under this one');
    });

    it('can be stacked: a roll-up of a roll-up counts each typed-in number once, and counting one twice is refused', async () => {
      const company = await biz('Holdings', { kind: 'company' });
      const mid = await biz('Mid', { parentId: company.id, kind: 'group' });
      const a = await sales((await biz('A', { parentId: mid.id })).id);
      const c = await sales((await biz('C', { parentId: mid.id })).id);
      const midTotal = await card.createMeasurable(mid.id, { name: 'Mid sales', unit: 'currency', currency: 'CAD', owner: 'owner', memberIds: [a.id, c.id] });
      const top = (memberIds: string[], n: string) => card.createMeasurable(company.id, { name: n, unit: 'currency', currency: 'CAD', owner: 'owner', memberIds });
      await expect(top([midTotal.id, a.id], 'Twice')).rejects.toThrow('count twice');
      const all = await top([midTotal.id], 'All sales');
      await card.setValue(a.id, week(0), 10);
      await card.setValue(c.id, week(0), 5);
      expect((await row(company.id, 'All sales')).cells[week(0)]).toMatchObject({ value: 15, reported: { have: 2, total: 2 } });
      expect(await card.setMembers(all.id, [a.id])).toMatchObject({ id: all.id });
      expect((await row(company.id, 'All sales')).cells[week(0)]!.value).toBe(10);
    });

    it('take no typed-in numbers, keep their members from being archived or made unsummable, and keep their unit fixed', async () => {
      const { company, shopSales, labSales } = await family();
      const total = await card.createMeasurable(company.id, { name: 'Group sales', unit: 'currency', currency: 'CAD', owner: 'owner', memberIds: [shopSales.id, labSales.id] });
      await expect(card.setValue(total.id, week(0), 1)).rejects.toThrow('adds up the businesses below');
      await expect(card.archiveMeasurable(shopSales.id)).rejects.toThrow('roll-up adds it up');
      await expect(card.updateMeasurable(shopSales.id, { summable: false })).rejects.toThrow('Take it out');
      await expect(card.updateMeasurable(shopSales.id, { unit: 'count' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(card.setMembers(shopSales.id, [labSales.id])).rejects.toThrow('Only a roll-up');
      await card.archiveMeasurable(total.id);
      expect((await card.archiveMeasurable(shopSales.id)).archivedAt).not.toBeNull();
      // Bringing the roll-up back needs everything it adds up to be on the scorecard.
      await expect(card.restoreMeasurable(total.id)).rejects.toThrow('archived');
    });
  });

  describe('a week that missed its target', () => {
    it('can raise one issue about it, and only while that week is off track', async () => {
      const b = await biz('Shop');
      const m = await sales(b.id);
      await expect(card.raiseIssue(m.id, week(1))).rejects.toThrow('no number yet');
      await card.setValue(m.id, week(1), 400);
      await card.setValue(m.id, week(0), 1500);
      await expect(card.raiseIssue(m.id, week(0))).rejects.toThrow('met its target');
      await expect(card.raiseIssue(m.id, '2031-04-08')).rejects.toThrow('Monday');
      const raised = await card.raiseIssue(m.id, week(1));
      expect(raised).toMatchObject({ nodeId: b.id, horizon: 'short_term', source: 'scorecard', sourceRef: `${m.id}:${week(1)}`, status: 'open' });
      expect(raised.title).toBe(`Sales off track, week of ${week(1)}`);
      expect(raised.detail).toContain('was 400');
      expect(raised.detail).toContain('at least 1000');
      await expect(card.raiseIssue(m.id, week(1))).rejects.toMatchObject({ kind: 'conflict' });
      await issues.update(raised.id, { status: 'solved' });
      expect((await card.raiseIssue(m.id, week(1))).id).not.toBe(raised.id);
    });
  });

  it('is not changed on an archived business, and goes with the business', async () => {
    const b = await biz('Shop');
    const m = await sales(b.id);
    await card.setValue(m.id, week(0), 5);
    await nodes.archive(b.id);
    await expect(sales(b.id, { name: 'More' })).rejects.toThrow('Restore the business');
    await expect(card.setValue(m.id, week(0), 6)).rejects.toThrow('Restore the business');
    expect((await card.scorecard(b.id)).rows).toHaveLength(1);
    await pool.query('DELETE FROM venture_nodes WHERE id = $1', [b.id]);
    expect((await pool.query('SELECT 1 FROM venture_metric_values WHERE measurable_id = $1', [m.id])).rowCount).toBe(0);
  });
});
