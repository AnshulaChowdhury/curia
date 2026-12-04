// A business's own files, against real Postgres (ADR-097): uploaded with their bytes checked, kept once per business,
// listed business plans first, renamed and relabelled, archived and restored but never deleted. Skips without
// DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { NodeStore } from '../../src/ventures/node-store.js';
import { VentureFileStore } from '../../src/ventures/file-store.js';
import { VentureError } from '../../src/ventures/venture-error.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const md = (s: string) => Buffer.from(`# ${s}`);

describeIf('projects: a business\'s files', () => {
  let pool: pg.Pool;
  let nodes: NodeStore;
  let files: VentureFileStore;
  const wipe = async () => { await pool.query(`DELETE FROM venture_nodes WHERE name LIKE 'F-%'`); };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    nodes = new NodeStore(pool);
    files = new VentureFileStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  it('keeps an upload with its bytes, lists business plans first, and gives the bytes back', async () => {
    const b = await nodes.create({ name: 'F-List' });
    await files.upload(b.id, 'notes.md', 'other', md('notes'));
    await files.upload(b.id, 'model.csv', 'pro_forma', Buffer.from('year,revenue\n2027,2400000\n'));
    const plan = await files.upload(b.id, 'plan.md', 'business_plan', md('plan'));
    expect(plan).toMatchObject({ filename: 'plan.md', format: 'md', kind: 'business_plan', uploadedFrom: 'projects', archivedAt: null });
    expect((await files.list(b.id)).map(f => f.filename)).toEqual(['plan.md', 'model.csv', 'notes.md']);
    expect((await files.download(plan.id)).bytes.toString()).toBe('# plan');
  });

  it('refuses the same file twice, a file that is not what it says, and an archived business', async () => {
    const b = await nodes.create({ name: 'F-Refuse' });
    await files.upload(b.id, 'plan.md', 'business_plan', md('same'));
    await expect(files.upload(b.id, 'copy.md', 'other', md('same'))).rejects.toMatchObject({ kind: 'conflict' });
    await expect(files.upload(b.id, 'plan.pdf', 'other', Buffer.from('<html>'))).rejects.toBeInstanceOf(VentureError);
    await expect(files.upload(b.id, 'plan.md', 'nonsense', md('x'))).rejects.toThrow(/kind must be/);
    await nodes.archive(b.id);
    await expect(files.upload(b.id, 'late.md', 'other', md('late'))).rejects.toThrow(/Restore the business/);
  });

  it('renames keeping the ending, relabels, archives and restores, and never deletes', async () => {
    const b = await nodes.create({ name: 'F-Change' });
    const f = await files.upload(b.id, 'plan.md', 'other', md('plan'));
    expect(await files.update(f.id, { filename: 'Moonray plan 2027.md', kind: 'business_plan' })).toMatchObject({ filename: 'Moonray plan 2027.md', kind: 'business_plan' });
    await expect(files.update(f.id, { filename: 'plan.pdf' })).rejects.toThrow(/Keep the \.md ending/);
    await files.archive(f.id);
    expect(await files.list(b.id)).toEqual([]);
    expect((await files.list(b.id, true)).map(x => x.archivedAt !== null)).toEqual([true]);
    await expect(files.archive(f.id)).rejects.toMatchObject({ kind: 'not_found' });
    // The same file kept again while archived: restoring the old copy would keep it twice.
    await files.upload(b.id, 'again.md', 'other', md('plan'));
    await expect(files.restore(f.id)).rejects.toMatchObject({ kind: 'conflict' });
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM venture_files WHERE node_id = $1', [b.id]);
    expect(rows[0].n).toBe(2);
  });
});
