// Books batches against real Postgres: the SQL behind the review flow. Skips without DATABASE_URL.
//
// The properties that matter, because a row that is approved gets posted to the real books:
//   - pushing the same batch again never touches an edit, a decision or a result;
//   - a posted row is final: no edit, decision or second result can change it;
//   - only approved rows with no result are offered for posting, and a failed row goes back to pending.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { BatchError, BatchStore, type PushedRow } from '../../src/books/batch-store.js';
import { ExpenseStore, type Ref } from '../../src/expenses/expense-store.js';
import { PaymentStore } from '../../src/expenses/payment-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

const row = (id: string, extra: Record<string, unknown> = {}): PushedRow =>
  ({ id, account: 'rbc-chequing-4530', amount: '-12.00', date: '2026-11-02', description: `ROW ${id}`, flags: [], category: 'Bank charges', ...extra });

describeIf('books batches', () => {
  let pool: pg.Pool;
  let store: BatchStore;
  const created: string[] = [];
  const newBatch = () => { const id = randomBytes(8).toString('hex'); created.push(id); return id; };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    store = new BatchStore(pool);
  });

  afterAll(async () => {
    if (created.length > 0) await pool.query('DELETE FROM books_batches WHERE batch_id = ANY($1::text[])', [created]);
    await pool.end();
  });

  it('stores a batch and reads it back with the rows in date order', async () => {
    const id = newBatch();
    await store.upsertBatch(id, { status: 'ready', counts: { total: 2 } }, [row('r2', { date: '2026-11-03' }), row('r1')]);
    const b = await store.getBatch(id);
    expect(b.report).toMatchObject({ status: 'ready' });
    expect(b.rows.map(r => r.id)).toEqual(['r1', 'r2']);
    expect(b.rows[0]).toMatchObject({ decision: 'pending', result: null, edits: {} });
    const list = (await store.listBatches()).find(x => x.batch_id === id)!;
    expect(list).toMatchObject({ rows: 2, pending: 2, approved: 0, posted: 0 });
  });

  it('a re-push adds new rows and refreshes the report but never touches edits, decisions or results', async () => {
    const id = newBatch();
    await store.upsertBatch(id, { v: 1 }, [row('r1'), row('r2'), row('r3')]);
    await store.editRow(id, 'r1', { category: 'Software subscriptions', payee: 'Canva' });
    await store.decide(id, ['r2'], 'approved');
    await store.recordResults(id, { r2: { status: 'posted', qbo_id: '55', entity: 'Purchase' } });
    await store.decide(id, ['r3'], 'skipped');

    await store.upsertBatch(id, { v: 2 }, [row('r1', { description: 'CHANGED' }), row('r2', { description: 'CHANGED' }), row('r3', { description: 'CHANGED' }), row('r4')]);
    const b = await store.getBatch(id);
    expect(b.report).toEqual({ v: 2 });
    const by = Object.fromEntries(b.rows.map(r => [r.id, r]));
    expect(by['r1']).toMatchObject({ decision: 'pending', edits: { category: 'Software subscriptions', payee: 'Canva' } });
    expect(by['r1']!.row['description']).toBe('CHANGED');              // pending: pushed data refreshed
    expect(by['r1']!.row['category']).toBe('Software subscriptions');  // the edit still wins
    expect(by['r2']).toMatchObject({ decision: 'approved', result: { status: 'posted', qbo_id: '55' } });
    expect(by['r2']!.row['description']).toBe('ROW r2');               // posted: untouched
    expect(by['r3']).toMatchObject({ decision: 'skipped' });
    expect(by['r3']!.row['description']).toBe('ROW r3');               // decided: untouched
    expect(by['r4']).toMatchObject({ decision: 'pending' });
  });

  it('edits only the allowed fields, only while pending, and removes an edit with null', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [row('r1')]);
    const edited = await store.editRow(id, 'r1', { class: 'Operations', location: 'Krisette and Co.' });
    expect(edited.row).toMatchObject({ class: 'Operations', location: 'Krisette and Co.' });
    const cleared = await store.editRow(id, 'r1', { class: null });
    expect(cleared.edits).toEqual({ location: 'Krisette and Co.' });
    await expect(store.editRow(id, 'r1', { amount: '1' })).rejects.toBeInstanceOf(BatchError);
    await expect(store.editRow(id, 'nope', { class: 'x' })).rejects.toMatchObject({ kind: 'not_found' });
    await store.decide(id, ['r1'], 'approved');
    await expect(store.editRow(id, 'r1', { class: 'x' })).rejects.toMatchObject({ kind: 'locked' });
  });

  it('will not approve a flagged row until it has a category, and changes nothing if any row is refused', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [
      row('ok'),
      row('flagged', { category: '', flags: [{ kind: 'needs_category', message: 'no rule' }] }),
    ]);
    await expect(store.decide(id, ['ok', 'flagged'], 'approved')).rejects.toThrow(/choose a category/);
    expect((await store.getBatch(id)).rows.map(r => r.decision)).toEqual(['pending', 'pending']);   // all or nothing
    await store.editRow(id, 'flagged', { category: 'Bank charges' });
    expect(await store.decide(id, ['ok', 'flagged'], 'approved')).toBe(2);
    await expect(store.decide(id, ['ok', 'ghost'], 'approved')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('offers approved rows with the edits merged in, until the agent reports on them', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [row('r1'), row('r2'), row('r3')]);
    await store.editRow(id, 'r1', { category: 'Dues and subscriptions' });
    await store.decide(id, ['r1', 'r2'], 'approved');
    const mine = (await store.approvedForPosting()).find(b => b.batch_id === id)!;
    expect(mine.rows.map(r => r['id'])).toEqual(['r1', 'r2']);
    expect(mine.rows[0]).toMatchObject({ category: 'Dues and subscriptions', amount: '-12.00' });
    await store.recordResults(id, { r1: { status: 'posted', qbo_id: '9' }, r2: { status: 'posted', qbo_id: '10' } });
    expect((await store.approvedForPosting()).find(b => b.batch_id === id)).toBeUndefined();
  });

  it('a failed or by-hand result sends the row back to pending, and approving again offers it afresh', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [row('f'), row('m'), row('s')]);
    await store.decide(id, ['f', 'm', 's'], 'approved');
    const out = await store.recordResults(id, {
      f: { status: 'failed', message: 'Account is missing' },
      m: { status: 'manual', message: 'enter by hand' },
      s: { status: 'skipped', message: 'already in QuickBooks' },
    });
    expect(out).toEqual({ recorded: 3, ignored: [] });
    let by = Object.fromEntries((await store.getBatch(id)).rows.map(r => [r.id, r]));
    expect(by['f']).toMatchObject({ decision: 'pending', result: { status: 'failed', message: 'Account is missing' } });
    expect(by['m']).toMatchObject({ decision: 'pending', result: { status: 'manual' } });
    expect(by['s']).toMatchObject({ decision: 'skipped', result: { status: 'skipped' } });
    expect((await store.approvedForPosting()).find(b => b.batch_id === id)).toBeUndefined();
    await store.decide(id, ['f'], 'approved');
    by = Object.fromEntries((await store.getBatch(id)).rows.map(r => [r.id, r]));
    expect(by['f']!.result).toBeNull();
    expect((await store.approvedForPosting()).find(b => b.batch_id === id)!.rows.map(r => r['id'])).toEqual(['f']);
    const summary = (await store.listBatches()).find(x => x.batch_id === id)!;
    expect(summary).toMatchObject({ manual: 1, skipped: 1, approved: 1 });
  });

  it('a posted row is final: it cannot be edited, un-approved, skipped or reported on again', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [row('r1')]);
    await store.decide(id, ['r1'], 'approved');
    await store.recordResults(id, { r1: { status: 'posted', qbo_id: '1', entity: 'Purchase' } });
    await expect(store.editRow(id, 'r1', { category: 'x' })).rejects.toMatchObject({ kind: 'locked' });
    for (const d of ['pending', 'skipped', 'approved'] as const) {
      await expect(store.decide(id, ['r1'], d)).rejects.toMatchObject({ kind: 'locked' });
    }
    const again = await store.recordResults(id, { r1: { status: 'failed', message: 'late duplicate' } });
    expect(again).toEqual({ recorded: 0, ignored: ['r1'] });
    expect((await store.getBatch(id)).rows[0]).toMatchObject({ decision: 'approved', result: { status: 'posted', qbo_id: '1' } });
  });

  it('ignores results for rows that were not approved, and rejects a malformed or unknown report', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [row('r1')]);
    expect(await store.recordResults(id, { r1: { status: 'posted' }, nope: { status: 'posted' } })).toEqual({ recorded: 0, ignored: ['r1', 'nope'] });
    await expect(store.recordResults(id, { r1: { status: 'done' } })).rejects.toBeInstanceOf(BatchError);
    await expect(store.recordResults('ffffffffffffffff', { r1: { status: 'posted' } })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('stores hostile text as plain data', async () => {
    const id = newBatch();
    const evil = `'); DROP TABLE books_batches; -- <script>alert(1)</script>`;
    await store.upsertBatch(id, {}, [row('r1', { description: evil })]);
    expect((await store.getBatch(id)).rows[0]!.row['description']).toBe(evil);
    await store.editRow(id, 'r1', { payee: evil.slice(0, 150) });
    expect((await pool.query('SELECT count(*)::int AS n FROM books_batches')).rows[0].n).toBeGreaterThan(0);
  });

  it('Morning Brief: counts the newest batch, and finds the rows that need the owner', async () => {
    const id = newBatch();
    await store.upsertBatch(id, {}, [
      row('a', { qbo_status: 'already booked' }), row('b', { qbo_status: 'MISSING' }), row('c', { qbo_status: 'MISSING' }),
      row('d', { qbo_status: 'TIMING' }), row('e', { qbo_status: 'MISSING', category: undefined, description: 'MYSTERY VENDOR', date: '2026-12-31' }),
    ]);
    const before = await store.reviewCount();
    // the newest batch is the one just pushed: 5 rows, 2 matched (already booked + timing)
    expect(await store.latestBatchCounts()).toMatchObject({ batchId: id, total: 5, matched: 2 });
    await store.decide(id, ['b', 'c'], 'approved');
    await store.recordResults(id, { b: { status: 'posted', qbo_id: '9', entity: 'Purchase' }, c: { status: 'failed', message: 'Account is missing' } });
    // b is posted (counts as matched, leaves review), c failed (back with the owner), a, d, e are undecided
    expect(await store.latestBatchCounts()).toMatchObject({ total: 5, matched: 3 });
    const cards = await store.reviewCards(200);
    const mine = cards.filter(c => c.batchId === id.slice(0, 8));
    expect(mine.map(c => c.id).sort()).toEqual(['a', 'c', 'd', 'e']);
    expect(mine[0]!.id).toBe('e');                                                 // newest transaction date first
    expect(mine.find(c => c.id === 'c')!.reasons).toEqual(['Could not be posted: Account is missing']);
    expect(mine.find(c => c.id === 'e')!.reasons).toEqual(['Needs a category']);
    expect(await store.reviewCount()).toBe(before - 1);                             // b was posted and left review; c failed and is still counted
    expect(await store.reviewCards(1)).toHaveLength(1);
  });
});

// Company expense reports (ADR-076). They live in this file because they push batch rows, and the counts above are of
// every batch in the database: the two must not run at the same time.
describeIf('company expense reports', () => {
  let pool: pg.Pool;
  let batches: BatchStore;
  let store: ExpenseStore;
  let payments: PaymentStore;
  const created: string[] = [];

  const at = (id: string): Ref => ({ id, name: `Name ${id}` });
  const FILLED = { location: at('loc-a'), qboClass: at('cls-1'), expenseAccount: at('acc-1'), taxCode: at('tax-1') };

  const category = async (name: string, company: Parameters<ExpenseStore['saveCategory']>[1] | null = FILLED): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>('INSERT INTO budget_categories (name) VALUES ($1) RETURNING id', [`X-${name}`]);
    if (company) await store.saveCategory(rows[0]!.id, company);
    return rows[0]!.id;
  };
  /** A bank transaction: `cents` as the budget stores it, so money out is negative. */
  const spend = async (categoryId: string, date: string, cents: number, account = 'X Card', payee = 'Invented Supplies'): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO budget_transactions (account, txn_date, payee, amount_cents, category_id, source, fingerprint)
       VALUES ($1, $2, $3, $4, $5, 'you', $6) RETURNING id`,
      [account, date, payee, cents, categoryId, randomBytes(16).toString('hex')]);
    return rows[0]!.id;
  };
  const label = async (name: string, account: string, vendor: string | null = `ven-${name}`): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>('INSERT INTO budget_labels (name) VALUES ($1) RETURNING id', [`X-${name}`]);
    await pool.query('INSERT INTO budget_account_labels (account, label_id) VALUES ($1, $2)', [account, rows[0]!.id]);
    if (vendor) await store.setLabelVendor(rows[0]!.id, at(vendor));
    return rows[0]!.id;
  };
  const reports = async () => (await store.refresh()).reports.sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.number - b.number);
  const submit = async (id: string) => store.submit(id, (await store.report(id)).lines.map(l => l.id));
  /** One submitted report owing `cents`, in a month of its own. */
  const owed = async (cents: number, month = '03'): Promise<string> => {
    const c = await category(`Owed ${month}`);
    await label(`Owed ${month}`, `X Owed ${month}`);
    await spend(c, `2018-${month}-02`, -cents, `X Owed ${month}`);
    const r = (await reports()).find(x => x.periodStart === `2018-${month}-01`)!;
    await submit(r.id);
    return r.id;
  };
  const push = async (rows: PushedRow[]): Promise<string> => {
    const id = randomBytes(8).toString('hex');
    created.push(id);
    await batches.upsertBatch(id, {}, rows);
    return id;
  };
  const out = (id: string, amount: string, extra: Record<string, unknown> = {}): PushedRow =>
    row(id, { amount, date: '2018-04-05', account: 'x-chequing', fitid: randomBytes(8).toString('hex'), qbo_status: 'MISSING', ...extra });
  const held = async (batchId: string) => (await batches.getBatch(batchId)).rows.filter(r => r.expenseReports).map(r => r.id);
  const offered = async (batchId: string) => (await batches.approvedForPosting()).find(b => b.batch_id === batchId)?.rows.map(r => r['id']) ?? [];

  // The year 2018 keeps these transactions apart from the budget suites, which delete by date while this one runs
  // (2029, 2031, and everything from 2032 on).
  const wipe = async () => {
    await pool.query('DELETE FROM expense_payments');
    await pool.query('DELETE FROM expense_bank_payments');
    await pool.query(`UPDATE expense_reports SET status = 'draft'`);
    await pool.query('DELETE FROM expense_reports');
    await pool.query('DELETE FROM expense_exclusions');
    await pool.query('DELETE FROM expense_settings');
    await pool.query(`DELETE FROM budget_transactions WHERE txn_date >= '2018-01-01' AND txn_date < '2019-01-01'`);
    await pool.query(`DELETE FROM budget_categories WHERE name LIKE 'X-%'`);
    await pool.query(`DELETE FROM budget_account_labels WHERE account LIKE 'X %'`);
    await pool.query(`DELETE FROM budget_labels WHERE name LIKE 'X-%'`);
    if (created.length > 0) await pool.query('DELETE FROM books_batches WHERE batch_id = ANY($1::text[])', [created]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    batches = new BatchStore(pool);
    store = new ExpenseStore(pool, 'America/Toronto', () => new Date('2018-03-15T12:00:00Z'));
    payments = new PaymentStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  describe('drafts', () => {
    it('makes one draft per month, location and account label, and the same ones however often it runs', async () => {
      const office = await category('Office');
      const travel = await category('Travel', { ...FILLED, location: at('loc-b') });
      const home = await category('Home', null);
      await label('One', 'X Card');
      await label('Two', 'X Other Card');
      await spend(office, '2018-03-02', -10_000);
      await spend(office, '2018-03-20', 2_500);                       // a refund
      await spend(office, '2018-03-04', -300, 'X Other Card');
      await spend(travel, '2018-03-05', -4_000);
      await spend(office, '2018-04-01', -700);
      await spend(home, '2018-03-06', -999);

      await Promise.all([store.refresh(), store.refresh(), store.refresh(), store.refresh()]);
      const all = await reports();
      expect(all.map(r => [r.periodStart, r.periodEnd, r.location.id, r.label?.name, r.totalCents, r.lineCount]).sort()).toEqual([
        ['2018-03-01', '2018-03-31', 'loc-a', 'X-One', 7_500, 2],
        ['2018-03-01', '2018-03-31', 'loc-a', 'X-Two', 300, 1],
        ['2018-03-01', '2018-03-31', 'loc-b', 'X-One', 4_000, 1],
        ['2018-04-01', '2018-04-30', 'loc-a', 'X-One', 700, 1],
      ]);
      expect(all.every(r => r.state === 'draft')).toBe(true);
      const march = await store.report(all.find(r => r.totalCents === 7_500)!.id);
      expect(march).toMatchObject({ vendor: at('ven-One'), billDate: '2018-03-20', ownVendor: false });
      expect(march.lines.map(l => l.amountCents)).toEqual([10_000, -2_500]);
      expect(march.lines[0]).toMatchObject({ expenseAccount: at('acc-1'), taxCode: at('tax-1'), qboClass: at('cls-1') });
    });

    it('starts with the current month until the owner moves the start back', async () => {
      const office = await category('Office');
      await spend(office, '2018-02-27', -100);
      await spend(office, '2018-03-01', -200);
      const first = await store.refresh();
      expect(first.settings).toEqual({ frequency: 'monthly', startDate: '2018-03-01' });
      expect(first.reports.map(r => r.totalCents)).toEqual([200]);
      await store.saveSettings({ frequency: 'monthly', startDate: '2018-02-01' });
      expect((await reports()).map(r => r.totalCents)).toEqual([100, 200]);
      await expect(store.saveSettings({ frequency: 'daily', startDate: '2018-02-01' })).rejects.toMatchObject({ kind: 'invalid' });
      await expect(store.saveSettings({ frequency: 'monthly', startDate: '2018-02-30' })).rejects.toMatchObject({ kind: 'invalid' });
    });

    it('says which categories lack a location and which accounts lack a label', async () => {
      const ready = await category('Office');
      const nowhere = await category('Nowhere', {});
      await spend(ready, '2018-03-02', -100, 'X Plain Card');
      await spend(nowhere, '2018-03-02', -100);
      const page = await store.refresh();
      expect(page.attention.noLocation).toEqual([{ categoryId: nowhere, name: 'X-Nowhere', transactions: 1 }]);
      expect(page.attention.unlabelled).toEqual([{ account: 'X Plain Card', transactions: 1 }]);
      expect(page.reports).toHaveLength(1);
      expect(page.reports[0]).toMatchObject({ label: null, vendor: null });
    });

    it('follows the budget, keeping what the owner chose on a line', async () => {
      const office = await category('Office');
      const meals = await category('Meals', { ...FILLED, location: at('loc-b'), expenseAccount: at('acc-2') });
      const home = await category('Home', null);
      const kept = await spend(office, '2018-03-02', -100);
      const moving = await spend(office, '2018-03-03', -200);
      const [draft] = await reports();
      const line = (await store.report(draft!.id)).lines.find(l => l.transactionId === kept)!;
      await store.updateLine(draft!.id, line.id, { taxCode: at('tax-own'), memo: ' for the shop ', receiptKept: true });

      await pool.query('UPDATE budget_transactions SET category_id = $2 WHERE id = $1', [moving, meals]);
      let now = await reports();
      expect(now.map(r => [r.location.id, r.totalCents]).sort()).toEqual([['loc-a', 100], ['loc-b', 200]]);
      const after = (await store.report(draft!.id)).lines[0]!;
      expect(after).toMatchObject({ memo: 'for the shop', receiptKept: true, taxCode: at('tax-own'), expenseAccount: at('acc-1') });
      expect(after.own).toEqual({ expenseAccount: false, taxCode: true, qboClass: false });

      await pool.query('UPDATE budget_transactions SET category_id = $2 WHERE id = $1', [moving, home]);
      now = await reports();
      expect(now.map(r => r.totalCents)).toEqual([100]);
      await store.removeCategory(office);
      expect(await reports()).toEqual([]);
    });

    it('leaves a line off until it is restored, and moves one to the next report and back', async () => {
      const office = await category('Office');
      await spend(office, '2018-03-02', -100);
      const other = await spend(office, '2018-03-03', -200);
      let [draft] = await reports();
      let line = (await store.report(draft!.id)).lines.find(l => l.transactionId === other)!;
      await store.leaveOff(draft!.id, line.id);
      let page = await store.refresh();
      expect(page.reports.map(r => r.totalCents)).toEqual([100]);
      expect(page.leftOff).toMatchObject([{ transactionId: other, amountCents: 200 }]);
      await store.restore(other);
      page = await store.refresh();
      expect(page.reports.map(r => r.totalCents)).toEqual([300]);
      expect(page.leftOff).toEqual([]);

      [draft] = page.reports;
      line = (await store.report(draft!.id)).lines.find(l => l.transactionId === other)!;
      await store.moveLine(draft!.id, line.id, 'next');
      let now = await reports();
      expect(now.map(r => [r.periodStart, r.totalCents])).toEqual([['2018-03-01', 100], ['2018-04-01', 200]]);
      line = (await store.report(now[1]!.id)).lines[0]!;
      expect(line.moved).toBe(true);
      await store.moveLine(now[1]!.id, line.id, 'back');
      now = await reports();
      expect(now.map(r => [r.periodStart, r.totalCents])).toEqual([['2018-03-01', 300]]);
    });

    it('regroups drafts when the frequency changes, and leaves submitted reports alone', async () => {
      const office = await category('Office');
      await label('One', 'X Card');
      await spend(office, '2018-03-06', -100);
      await spend(office, '2018-03-14', -200);
      await store.saveSettings({ frequency: 'weekly', startDate: '2018-03-01' });
      let all = await reports();
      expect(all.map(r => [r.periodStart, r.totalCents])).toEqual([['2018-03-05', 100], ['2018-03-12', 200]]);
      await submit(all[0]!.id);
      const line = (await store.report(all[1]!.id)).lines[0]!;
      await store.updateLine(all[1]!.id, line.id, { memo: 'kept' });
      await store.updateReport(all[1]!.id, { vendor: at('ven-own'), billDate: '2018-03-31' });
      await store.saveSettings({ frequency: 'monthly', startDate: '2018-03-01' });
      all = await reports();
      expect(all.map(r => [r.periodStart, r.state, r.totalCents])).toEqual([['2018-03-01', 'draft', 200], ['2018-03-05', 'submitted', 100]]);
      const regrouped = await store.report(all[0]!.id);
      expect(regrouped.lines[0]!.memo).toBe('kept');
      expect(regrouped).toMatchObject({ vendor: at('ven-One'), ownVendor: false, ownBillDate: false });
    });
  });

  describe('submitting', () => {
    it('needs a payee, a total above zero, every QuickBooks choice and the lines the owner saw', async () => {
      const bare = await category('Bare', { location: at('loc-a') });
      await spend(bare, '2018-03-02', -100);
      const [draft] = await reports();
      const seen = async () => (await store.report(draft!.id)).lines.map(l => l.id);
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('who is paid');
      await store.updateReport(draft!.id, { vendor: at('ven-own') });
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('expense account');
      await store.saveCategory(bare, { expenseAccount: at('acc-1'), taxCode: at('tax-1') });
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('class');
      await store.saveCategory(bare, { qboClass: at('cls-1') });

      const before = await seen();
      await spend(bare, '2018-03-03', -50);
      await expect(store.submit(draft!.id, before)).rejects.toMatchObject({ kind: 'conflict' });
      const refund = await spend(bare, '2018-03-04', 500);
      await expect(store.submit(draft!.id, [...await seen(), 'x'])).rejects.toMatchObject({ kind: 'conflict' });
      await store.refresh();
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('above zero');
      const refundLine = (await store.report(draft!.id)).lines.find(l => l.transactionId === refund)!;
      await store.leaveOff(draft!.id, refundLine.id);
      await store.submit(draft!.id, await seen());
      expect(await store.report(draft!.id)).toMatchObject({ state: 'submitted', totalCents: 150, outstandingCents: 150, billDate: '2018-03-03', vendor: at('ven-own') });
    });

    it('fixes the report, flags later budget changes, and sends late expenses to the next open report', async () => {
      const office = await category('Office');
      const home = await category('Home', null);
      await label('One', 'X Card');
      const first = await spend(office, '2018-03-10', -100);
      const [draft] = await reports();
      await submit(draft!.id);

      await store.saveCategory(office, { taxCode: at('tax-later') });
      let report = await store.report(draft!.id);
      expect(report.lines[0]).toMatchObject({ taxCode: at('tax-1'), changes: [] });          // what it was submitted with
      const lineId = report.lines[0]!.id;
      await expect(store.updateLine(draft!.id, lineId, { memo: 'late' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(store.updateReport(draft!.id, { billDate: '2018-03-31' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(store.leaveOff(draft!.id, lineId)).rejects.toMatchObject({ kind: 'conflict' });
      await store.updateLine(draft!.id, lineId, { receiptKept: true });
      // The database refuses too, whoever asks.
      await expect(pool.query('UPDATE expense_report_lines SET amount_cents = 1 WHERE id = $1', [lineId])).rejects.toThrow('submitted');
      await expect(pool.query('DELETE FROM expense_report_lines WHERE id = $1', [lineId])).rejects.toThrow('submitted');
      await expect(pool.query('DELETE FROM expense_reports WHERE id = $1', [draft!.id])).rejects.toThrow('submitted');

      await spend(office, '2018-03-11', -40);                                                // arrives after March went in
      await pool.query('UPDATE budget_transactions SET category_id = $2 WHERE id = $1', [first, home]);
      const all = await reports();
      expect(all.map(r => [r.periodStart, r.state, r.totalCents, r.changedCount]))
        .toEqual([['2018-03-01', 'submitted', 100, 1], ['2018-04-01', 'draft', 40, 0]]);
      report = await store.report(draft!.id);
      expect(report.lines[0]!.changes).toEqual(['Its budget category changed', 'No longer a company expense']);
      expect(report.lines[0]!.receiptKept).toBe(true);
    });

    it('can be reopened, which takes the late expenses back and the current QuickBooks choices', async () => {
      const office = await category('Office');
      await label('One', 'X Card');
      await spend(office, '2018-03-10', -100);
      const [draft] = await reports();
      await submit(draft!.id);
      await spend(office, '2018-03-11', -40);
      await store.refresh();
      await store.saveCategory(office, { taxCode: at('tax-later') });
      await store.reopen(draft!.id);
      const all = await reports();
      expect(all.map(r => [r.id, r.state, r.totalCents])).toEqual([[draft!.id, 'draft', 140]]);
      expect((await store.report(draft!.id)).lines.map(l => l.taxCode?.id)).toEqual(['tax-later', 'tax-later']);
      await expect(store.reopen(draft!.id)).rejects.toMatchObject({ kind: 'conflict' });
    });
  });

  describe('repayment', () => {
    it('takes part payments, spreads one bank payment over reports, and never exceeds either', async () => {
      const march = await owed(10_000, '03');
      const april = await owed(8_000, '04');
      const batch = await push([out('p1', '-150.00'), out('in', '20.00')]);
      await expect(payments.applyBankRow(march, { batchId: batch, rowId: 'in', amountCents: 100 })).rejects.toThrow('paid out');
      await expect(payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_001 })).rejects.toThrow('still owed');
      await expect(payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 0 })).rejects.toMatchObject({ kind: 'invalid' });
      await expect(payments.applyBankRow(march, { batchId: batch, rowId: 'nope', amountCents: 1 })).rejects.toMatchObject({ kind: 'not_found' });

      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000 });
      expect(await store.report(march)).toMatchObject({ state: 'paid', paidCents: 10_000, outstandingCents: 0 });
      expect((await payments.bankRows()).filter(r => r.batchId === batch)).toMatchObject([{ rowId: 'p1', amountCents: 15_000, remainingCents: 5_000 }]);
      await expect(payments.applyBankRow(april, { batchId: batch, rowId: 'p1', amountCents: 5_001 })).rejects.toThrow('$50.00');
      await payments.applyBankRow(april, { batchId: batch, rowId: 'p1', amountCents: 5_000 });
      await expect(payments.applyBankRow(april, { batchId: batch, rowId: 'p1', amountCents: 1 })).rejects.toThrow('already on this report');
      expect(await store.report(april)).toMatchObject({ state: 'part_paid', outstandingCents: 3_000 });
      expect((await payments.bankRows()).filter(r => r.batchId === batch)).toEqual([]);
      await expect(store.reopen(april)).rejects.toThrow('Remove its payments');
      await expect(pool.query(`UPDATE expense_reports SET status = 'draft' WHERE id = $1`, [april])).rejects.toThrow('paid_needs_submitted');
      await expect(pool.query('UPDATE expense_payments SET amount_cents = 1')).rejects.toThrow('cannot be changed');

      for (const p of (await store.report(april)).payments) await payments.remove(april, p.id);
      await store.reopen(april);
      await expect(payments.addManual(april, { amountCents: 100, paidOn: '2018-04-20' })).rejects.toThrow('Submit');
    });

    it('holds an applied row back from the books agent until the payment is removed', async () => {
      const march = await owed(10_000);
      const first = out('p1', '-60.00');
      const batch = await push([first, out('p2', '-70.00')]);
      const waiting = await batches.reviewCount();
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 2_000 });

      expect(await held(batch)).toEqual(['p1']);
      expect((await batches.getBatch(batch)).rows.find(r => r.id === 'p1')!.expenseReports).toMatchObject([{ id: march, appliedCents: 2_000 }]);
      expect(await batches.reviewCount()).toBe(waiting - 1);
      expect((await batches.reviewCards(200)).filter(c => c.batchId === batch.slice(0, 8)).map(c => c.id)).toEqual(['p2']);
      expect((await batches.listBatches()).find(b => b.batch_id === batch)).toMatchObject({ rows: 2, pending: 1, held: 1 });
      await expect(batches.decide(batch, ['p1', 'p2'], 'approved')).rejects.toThrow('expense report');
      await batches.decide(batch, ['p2'], 'approved');
      expect(await offered(batch)).toEqual(['p2']);

      // The same bank transaction in a later batch, under another row id, is held too; a push cannot rewrite the first.
      const again = await push([{ ...first, id: 'q1' }]);
      await expect(batches.decide(again, ['q1'], 'approved')).rejects.toThrow('expense report');
      expect(await held(again)).toEqual(['q1']);
      await batches.upsertBatch(batch, {}, [{ ...first, amount: '-1.00', description: 'CHANGED' }]);
      expect((await batches.getBatch(batch)).rows.find(r => r.id === 'p1')!.row).toMatchObject({ amount: '-60.00', description: 'ROW p1' });
      expect((await payments.bankRows()).filter(r => [batch, again].includes(r.batchId) && r.amountCents === 6_000)).toMatchObject([{ remainingCents: 4_000 }]);

      // Even a row somehow approved while held is never handed over.
      await pool.query(`UPDATE books_batch_rows SET decision = 'approved' WHERE batch_id = $1 AND row_id = 'q1'`, [again]);
      expect(await offered(again)).toEqual([]);
      await pool.query(`UPDATE books_batch_rows SET decision = 'pending' WHERE batch_id = $1 AND row_id = 'q1'`, [again]);

      await payments.remove(march, (await store.report(march)).payments[0]!.id);
      expect(await held(batch)).toEqual([]);
      await batches.decide(again, ['q1'], 'approved');
      expect(await offered(again)).toEqual(['q1']);
    });

    it('refuses a row waiting for the agent, and asks first when QuickBooks may already have it', async () => {
      const march = await owed(100_000);
      const batch = await push([
        out('wait', '-10.00'), out('had', '-11.00'), out('booked', '-12.00', { qbo_status: 'already booked' }),
        out('posted', '-13.00'), out('skipped', '-14.00'),
      ]);
      const pay = (rowId: string, cents: number, confirm?: string[]) => payments.applyBankRow(march, { batchId: batch, rowId, amountCents: cents, confirm });
      await batches.decide(batch, ['wait'], 'approved');
      await expect(pay('wait', 1_000, ['offered_to_agent', 'already_booked', 'duplicate'])).rejects.toThrow('undo the approval');

      await batches.decide(batch, ['had'], 'approved');
      await offered(batch);
      await batches.decide(batch, ['had'], 'pending');
      await expect(pay('had', 1_100)).rejects.toMatchObject({ kind: 'conflict', warnings: [{ kind: 'offered_to_agent' }] });
      await pay('had', 1_100, ['offered_to_agent']);

      await expect(pay('booked', 1_200)).rejects.toMatchObject({ warnings: [{ kind: 'already_booked' }] });
      await pay('booked', 1_200, ['already_booked']);
      await batches.decide(batch, ['posted', 'skipped'], 'approved');
      await batches.recordResults(batch, { posted: { status: 'posted', qbo_id: '1' }, skipped: { status: 'skipped' } });
      for (const [id, cents] of [['posted', 1_300], ['skipped', 1_400]] as const) {
        await expect(pay(id, cents)).rejects.toMatchObject({ warnings: [{ kind: 'already_booked' }] });
        await pay(id, cents, ['already_booked']);
      }
      const notes = new Map((await store.report(march)).payments.map(p => [p.bank!.rowId, p.bank!.bookedNote]));
      expect(notes.get('had')).toBeNull();
      expect(notes.get('booked')).toContain('already booked');
      expect(notes.get('posted')).toContain('posted');
    });

    it('warns about a payment that looks like one already recorded', async () => {
      const march = await owed(100_000, '03');
      const april = await owed(100_000, '04');
      const batch = await push([out('ofx', '-25.00'), out('csv', '-25.00', { fitid: null })]);
      await payments.applyBankRow(march, { batchId: batch, rowId: 'ofx', amountCents: 2_500 });
      await expect(payments.applyBankRow(april, { batchId: batch, rowId: 'csv', amountCents: 2_500 }))
        .rejects.toMatchObject({ warnings: [{ kind: 'duplicate' }] });
      await expect(payments.addManual(april, { amountCents: 2_500, paidOn: '2018-04-05' })).rejects.toMatchObject({ warnings: [{ kind: 'duplicate' }] });
      await payments.addManual(april, { amountCents: 2_500, paidOn: '2018-04-05', note: 'cheque', confirm: ['duplicate'] });
      await payments.addManual(april, { amountCents: 900, paidOn: '2018-04-09' });
      expect(await store.report(april)).toMatchObject({ paidCents: 3_400 });
      await expect(payments.addManual(april, { amountCents: 100, paidOn: 'soon' })).rejects.toMatchObject({ kind: 'invalid' });
    });

    it('stays within the totals when payments arrive together', async () => {
      const march = await owed(10_000, '03');
      const april = await owed(10_000, '04');
      const may = await owed(10_000, '05');
      const batch = await push([out('p1', '-100.00')]);
      // Each fits the report alone; together they do not.
      const manual = await Promise.allSettled([6_000, 7_000].map((c, i) => payments.addManual(march, { amountCents: c, paidOn: `2018-04-1${i}` })));
      expect(manual.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      // Each fits the bank payment alone; together they do not.
      const row = await Promise.allSettled([april, may].map(id => payments.applyBankRow(id, { batchId: batch, rowId: 'p1', amountCents: 6_000 })));
      expect(row.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const { rows } = await pool.query<{ applied: string }>('SELECT applied_cents::text AS applied FROM expense_bank_payments');
      expect(rows).toEqual([{ applied: '6000' }]);
      await expect(pool.query('UPDATE expense_bank_payments SET applied_cents = amount_cents + 1')).rejects.toThrow('within_amount');
    });

    it('lets only one of approving and applying a row win', async () => {
      const march = await owed(100_000);
      for (let i = 0; i < 5; i++) {
        const batch = await push([out(`r${i}`, `-${i + 1}.00`)]);
        const both = await Promise.allSettled([
          batches.decide(batch, [`r${i}`], 'approved'),
          payments.applyBankRow(march, { batchId: batch, rowId: `r${i}`, amountCents: (i + 1) * 100 }),
        ]);
        expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      }
    });
  });
});
