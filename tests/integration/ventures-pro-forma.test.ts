// A business's pro forma against real Postgres (ADR-099): a draft is saved and adopted like the vision, an adopted
// version never changes, its statements and calibration come back with it, its workbook can be kept with the business's
// files once, and a personal project keeps none. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { NodeStore } from '../../src/ventures/node-store.js';
import { ProFormaStore } from '../../src/ventures/pro-forma/pro-forma-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const plan = (price: number) => ({ startMonth: '2027-01', years: 3, opening: { cash: 20000 }, revenue: [{ name: 'Coffee', unitsPerMonth: 1000, unitPrice: price }] });

describeIf('projects: a business\'s pro forma', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let store: ProFormaStore;
  const wipe = async () => { await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'PF-%'`); };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    nodes = new NodeStore(pool);
    store = new ProFormaStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  it('saves a draft with its statements, adopts it, and keeps the adopted one as it was', async () => {
    const b = await nodes.create({ name: 'PF-Shop' });
    expect(await store.get(b.id)).toEqual({ current: null, draft: null, history: [] });
    const draft = await store.saveDraft(b.id, plan(5), [], null);
    expect(draft).toMatchObject({ version: 1, status: 'draft', revision: 1, origin: 'typed', calibration: null });
    expect(draft.statements.years[0]!.revenue).toBe(6000000);
    expect(draft.statements.checks.balanced).toBe(true);
    expect(draft.assumptions).toMatchObject({ opening: { cash: 20000 }, revenue: [{ unitPrice: 5 }] });
    await expect(store.saveDraft(b.id, plan(6), [], null)).rejects.toMatchObject({ kind: 'conflict' });
    const again = await store.saveDraft(b.id, plan(6), [], 1);
    expect(again.revision).toBe(2);
    await expect(store.adopt(b.id, 1)).rejects.toMatchObject({ kind: 'conflict' });
    const current = await store.adopt(b.id, 2);
    expect(current).toMatchObject({ version: 1, status: 'current' });
    await store.saveDraft(b.id, plan(7), [], null);
    await store.adopt(b.id, 1);
    const view = await store.get(b.id);
    expect(view.current!.version).toBe(2);
    expect(view.history.map(h => [h.version, h.status])).toEqual([[2, 'current'], [1, 'superseded']]);
    await expect(pool.query(`UPDATE venture_pro_forma_versions SET assumptions = '{}' WHERE status = 'superseded' AND node_id = $1`, [b.id])).rejects.toThrow(/cannot be changed/);
  });

  it('reports how the model compares with the uploaded pro forma it was read from', async () => {
    const b = await nodes.create({ name: 'PF-Calibrated' });
    const draft = await store.saveDraft(b.id, plan(5), [
      { metric: 'revenue', year: 1, value: 60000, source: 'model.xlsx P&L!C5' },
      { metric: 'revenue', year: 2, value: 70000, source: 'model.xlsx P&L!D5' },
    ], null, 'Read from model.xlsx');
    expect(draft.origin).toBe('Read from model.xlsx');
    expect(draft.targets[0]).toEqual({ metric: 'revenue', year: 1, value: 60000, source: 'model.xlsx P&L!C5' });
    expect(draft.calibration).toMatchObject({ matched: 1, off: 1, results: [{ matches: true }, { matches: false, diffPct: -14.29 }] });
    await expect(store.saveDraft(b.id, plan(5), [{ metric: 'revenue', year: 9, value: 1, source: 's' }], 1)).rejects.toThrow(/year must be 1 to 3/);
  });

  it('makes the workbook, and keeps it with the business\'s files once', async () => {
    const b = await nodes.create({ name: 'PF-Files' });
    await expect(store.workbook(b.id)).rejects.toThrow(/no adopted pro forma/);
    await store.saveDraft(b.id, plan(5), [], null);
    expect((await store.workbook(b.id, 1)).filename).toBe('PF-Files pro forma v1 (draft).xlsx');
    await store.adopt(b.id, 1);
    const first = await store.saveToFiles(b.id);
    expect(first).toMatchObject({ filename: 'PF-Files pro forma v1.xlsx', alreadyThere: false });
    expect(await store.saveToFiles(b.id)).toMatchObject({ fileId: first.fileId, alreadyThere: true });
    const { rows } = await pool.query('SELECT kind, format FROM venture_files WHERE node_id = $1', [b.id]);
    expect(rows).toEqual([{ kind: 'pro_forma', format: 'xlsx' }]);
  });

  it('is for businesses only', async () => {
    const me = await nodes.create({ name: 'PF-Me', kind: 'personal' });
    await expect(store.get(me.id)).rejects.toThrow(/A personal project has no pro forma/);
    await expect(store.saveDraft(me.id, plan(5), [], null)).rejects.toThrow(/Change it to a business to plan a pro forma/);
  });
});
