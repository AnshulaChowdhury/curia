// Projects against real Postgres: how businesses nest, and how a vision moves from draft to adopted to history.
// Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { NodeStore, MAX_DEPTH } from '../../src/ventures/node-store.js';
import { VisionStore } from '../../src/ventures/vision-store.js';
import { emptyVision } from '../../src/ventures/vision-content.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

describeIf('projects: businesses and visions', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let vision: VisionStore;

  const wipe = async () => {
    // A parent cannot go while something is under it, so remove the leaves first, level by level.
    for (let pass = 0; pass < MAX_DEPTH + 1; pass += 1) {
      await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'N-%' AND id NOT IN (SELECT parent_id FROM venture_nodes WHERE parent_id IS NOT NULL)`);
    }
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    nodes = new NodeStore(pool);
    vision = new VisionStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const mine = async () => (await nodes.list(true)).filter(n => n.name.startsWith('N-'));
  const make = (name: string, parentId?: string) => nodes.create({ name: `N-${name}`, ...(parentId ? { parentId } : {}) });
  const draft = (purpose: string) => ({ ...emptyVision(), coreFocus: { purpose, niche: '' } });

  describe('the tree', () => {
    it('nests businesses, and keeps siblings in the order they were made', async () => {
      const company = await nodes.create({ name: 'N-Holdings', kind: 'company', timezone: 'America/Toronto', fiscalYearStartMonth: 4 });
      const a = await make('Alpha', company.id);
      const b = await make('Beta', company.id);
      expect(company).toMatchObject({ parentId: null, kind: 'company', timezone: 'America/Toronto', fiscalYearStartMonth: 4, archivedAt: null, visionVersion: null, hasDraft: false });
      expect([a.position, b.position]).toEqual([0, 1]);
      // The list is flat, in position order; the console builds the tree from the parent ids.
      const listed = await mine();
      expect(Object.fromEntries(listed.map(n => [n.name, n.parentId]))).toEqual({ 'N-Holdings': null, 'N-Alpha': company.id, 'N-Beta': company.id });
      expect(listed.filter(n => n.parentId === company.id).map(n => n.name)).toEqual(['N-Alpha', 'N-Beta']);
    });

    it('refuses a name already taken among live siblings, in any case, and frees it on archive', async () => {
      const root = await make('Root');
      await make('Same', root.id);
      await expect(make('same', root.id)).rejects.toMatchObject({ kind: 'conflict' });
      await make('Same'); // the same name at the top level is a different place
      const dup = await make('Other', root.id);
      await nodes.archive(dup.id);
      await make('Other', root.id);
      await expect(nodes.restore(dup.id)).rejects.toMatchObject({ kind: 'conflict' });
    });

    it('refuses a name that is blank, too long, or a bad kind, zone or month', async () => {
      await expect(nodes.create({ name: '   ' })).rejects.toThrow('Give the business a name');
      await expect(nodes.create({ name: 'N-' + 'x'.repeat(200) })).rejects.toThrow('120 characters');
      await expect(nodes.create({ name: 'N-K', kind: 'division' })).rejects.toThrow('kind must be');
      await expect(nodes.create({ name: 'N-Z', timezone: 'Mars/Olympus' })).rejects.toThrow('timezone');
      await expect(nodes.create({ name: 'N-M', fiscalYearStartMonth: 13 })).rejects.toThrow('1 to 12');
      await expect(nodes.create({ name: 'N-P', parentId: 'nope' })).rejects.toThrow('not a business id');
      await expect(nodes.create({ name: 'N-P', parentId: '11111111-1111-4111-8111-111111111111' })).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('allows MAX_DEPTH levels and no more, also when moving a whole branch', async () => {
      let parent = await make('L1');
      const chain = [parent];
      for (let level = 2; level <= MAX_DEPTH; level += 1) { parent = await make(`L${level}`, parent.id); chain.push(parent); }
      await expect(make('Too-deep', parent.id)).rejects.toMatchObject({ kind: 'conflict' });
      const branch = await make('Branch');
      await make('Branch-child', branch.id);
      // Branch is two levels tall; under L3 it would reach level 5.
      await expect(nodes.update(branch.id, { parentId: chain[MAX_DEPTH - 2]!.id })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(nodes.update(branch.id, { parentId: chain[MAX_DEPTH - 3]!.id })).resolves.toMatchObject({ parentId: chain[MAX_DEPTH - 3]!.id });
    });

    it('never lets a business go under itself or one of its own, even when two moves race', async () => {
      const a = await make('A');
      const b = await make('B', a.id);
      const c = await make('C', b.id);
      await expect(nodes.update(a.id, { parentId: a.id })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(nodes.update(a.id, { parentId: c.id })).rejects.toMatchObject({ kind: 'conflict' });
      const x = await make('X');
      const y = await make('Y');
      const results = await Promise.allSettled([nodes.update(x.id, { parentId: y.id }), nodes.update(y.id, { parentId: x.id })]);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const after = Object.fromEntries((await mine()).map(n => [n.name, n.parentId]));
      expect(after['N-X'] === y.id && after['N-Y'] === x.id).toBe(false);
    });

    it('moves a business to the top level, renames it, and changes only what was sent', async () => {
      const root = await make('Root');
      const child = await make('Child', root.id);
      const moved = await nodes.update(child.id, { parentId: null, name: 'N-Renamed' });
      expect(moved).toMatchObject({ parentId: null, name: 'N-Renamed', kind: 'business' });
      expect(await nodes.update(child.id, { fiscalYearStartMonth: 7 })).toMatchObject({ name: 'N-Renamed', fiscalYearStartMonth: 7 });
      await expect(nodes.update(child.id, { name: '' })).rejects.toThrow('Give the business a name');
      await expect(nodes.update('11111111-1111-4111-8111-111111111111', { name: 'N-Nope' })).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('archives only a business with no live ones under it, hides it, and restores it', async () => {
      const root = await make('Root');
      const child = await make('Child', root.id);
      await expect(nodes.archive(root.id)).rejects.toMatchObject({ kind: 'conflict' });
      const archived = await nodes.archive(child.id);
      expect(archived.archivedAt).not.toBeNull();
      expect((await nodes.list()).some(n => n.id === child.id)).toBe(false);
      expect((await nodes.list(true)).some(n => n.id === child.id)).toBe(true);
      await nodes.archive(root.id);
      await expect(nodes.restore(child.id)).rejects.toThrow('Restore the parent business first');
      await expect(make('New', root.id)).rejects.toThrow('Restore the parent business first');
      await nodes.restore(root.id);
      expect((await nodes.restore(child.id)).archivedAt).toBeNull();
    });
  });

  describe('the vision', () => {
    it('goes from draft to current to history, and each version keeps its own words', async () => {
      const biz = await make('Biz');
      expect(await vision.get(biz.id)).toEqual({ current: null, draft: null, history: [] });

      const first = await vision.saveDraft(biz.id, draft('one'), null);
      expect([first.version, first.status, first.revision]).toEqual([1, 'draft', 1]);
      const again = await vision.saveDraft(biz.id, draft('one, better'), 1);
      expect(again.revision).toBe(2);
      expect((await nodes.get(biz.id)).hasDraft).toBe(true);

      const adopted = await vision.adopt(biz.id, 2);
      expect([adopted.version, adopted.status]).toEqual([1, 'current']);
      expect(adopted.adoptedAt).not.toBeNull();
      expect(await nodes.get(biz.id)).toMatchObject({ visionVersion: 1, hasDraft: false });

      const second = await vision.saveDraft(biz.id, draft('two'), null);
      expect([second.version, second.revision]).toEqual([2, 1]);
      await vision.adopt(biz.id, 1);

      const view = await vision.get(biz.id);
      expect(view.current).toMatchObject({ version: 2, status: 'current' });
      expect(view.draft).toBeNull();
      expect(view.history.map(h => [h.version, h.status])).toEqual([[2, 'current'], [1, 'superseded']]);
      expect((await vision.getVersion(biz.id, 1)).content.coreFocus.purpose).toBe('one, better');
      await expect(vision.getVersion(biz.id, 9)).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('refuses a save or adopt made from a stale view, and one with nothing written', async () => {
      const biz = await make('Biz');
      await vision.saveDraft(biz.id, draft('x'), null);
      await expect(vision.saveDraft(biz.id, draft('y'), null)).rejects.toMatchObject({ kind: 'conflict' });
      await vision.saveDraft(biz.id, draft('y'), 1);
      await expect(vision.saveDraft(biz.id, draft('z'), 1)).rejects.toMatchObject({ kind: 'conflict' });
      await expect(vision.adopt(biz.id, 1)).rejects.toMatchObject({ kind: 'conflict' });
      await vision.saveDraft(biz.id, emptyVision(), 2);
      await expect(vision.adopt(biz.id, 3)).rejects.toThrow('Write something');
      await vision.discardDraft(biz.id);
      await expect(vision.adopt(biz.id, 1)).rejects.toMatchObject({ kind: 'not_found' });
      await expect(vision.discardDraft(biz.id)).rejects.toMatchObject({ kind: 'not_found' });
      // The draft being gone is also a stale view for a save that still expected it.
      await expect(vision.saveDraft(biz.id, draft('w'), 3)).rejects.toMatchObject({ kind: 'conflict' });
    });

    it('lets only one of two first saves in', async () => {
      const biz = await make('Biz');
      const results = await Promise.allSettled([vision.saveDraft(biz.id, draft('a'), null), vision.saveDraft(biz.id, draft('b'), null)]);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect((await vision.get(biz.id)).history).toHaveLength(1);
    });

    it('never lets the database change an adopted version\'s words', async () => {
      const biz = await make('Biz');
      await vision.saveDraft(biz.id, draft('kept'), null);
      await vision.adopt(biz.id, 1);
      await expect(pool.query(`UPDATE venture_vision_versions SET content = '{}'::jsonb WHERE node_id = $1`, [biz.id]))
        .rejects.toMatchObject({ constraint: 'venture_vision_adopted_immutable' });
      expect((await vision.getVersion(biz.id, 1)).content.coreFocus.purpose).toBe('kept');
    });

    it('refuses to change an archived business\'s vision, but still reads it', async () => {
      const biz = await make('Biz');
      await vision.saveDraft(biz.id, draft('kept'), null);
      await nodes.archive(biz.id);
      await expect(vision.saveDraft(biz.id, draft('more'), 1)).rejects.toThrow('Restore the business');
      expect((await vision.get(biz.id)).draft?.content.coreFocus.purpose).toBe('kept');
    });

    it('removes a secret from the words before they are kept', async () => {
      const biz = await make('Biz');
      const saved = await vision.saveDraft(biz.id, { ...emptyVision(), marketing: { ...emptyVision().marketing, guarantee: 'bank password: Sup3r-Secret!9' } }, null);
      expect(saved.content.marketing.guarantee).toContain('[secret removed]');
      expect(JSON.stringify(await vision.get(biz.id))).not.toContain('Sup3r');
    });

    it('goes with its business when that is removed', async () => {
      const biz = await make('Biz');
      await vision.saveDraft(biz.id, draft('x'), null);
      await pool.query('DELETE FROM venture_nodes WHERE id = $1', [biz.id]);
      const left = await pool.query('SELECT 1 FROM venture_vision_versions WHERE node_id = $1', [biz.id]);
      expect(left.rowCount).toBe(0);
    });
  });
});
