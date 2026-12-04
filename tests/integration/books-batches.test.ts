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
import { ExpenseSender, SETTLE_MS, type SendPreview } from '../../src/expenses/qbo-send.js';
import type { QboLists } from '../../src/expenses/qbo-lists.js';
import { QboApiError } from '../../src/quickbooks/qbo-connection.js';
import { requireCuriaTestDatabase } from './require-test-db.js';
import { BudgetStore } from '../../src/budget/budget-store.js';
import { TransferStore } from '../../src/budget/transfer-store.js';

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
  const owed = async (cents: number, month = '03', vendor?: string, location = 'loc-a'): Promise<string> => {
    const c = await category(`Owed ${month}`, { ...FILLED, location: at(location) });
    await label(`Owed ${month}`, `X Owed ${month}`, vendor);
    await spend(c, `2030-${month}-02`, -cents, `X Owed ${month}`);
    const r = (await reports()).find(x => x.periodStart === `2030-${month}-01`)!;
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
    row(id, { amount, date: '2030-04-05', account: 'x-chequing', fitid: randomBytes(8).toString('hex'), qbo_status: 'MISSING', ...extra });
  const held = async (batchId: string) => (await batches.getBatch(batchId)).rows.filter(r => r.expenseReports).map(r => r.id);
  const offered = async (batchId: string) => (await batches.approvedForPosting()).find(b => b.batch_id === batchId)?.rows.map(r => r['id']) ?? [];

  // The year 2030 keeps these transactions apart from the budget suites running alongside: they delete by date (2029,
  // 2031, and everything from 2032 on), and one expects no history before its own in 2029.
  const wipe = async () => {
    await pool.query('DELETE FROM expense_sends');
    await pool.query('DELETE FROM expense_dropped_requests');
    await pool.query('DELETE FROM expense_payments');
    await pool.query('DELETE FROM expense_bank_payments');
    await pool.query(`UPDATE expense_reports SET status = 'draft'`);
    await pool.query('DELETE FROM expense_reports');
    await pool.query('DELETE FROM expense_exclusions');
    await pool.query('DELETE FROM expense_settings');
    await pool.query(`DELETE FROM budget_transactions WHERE txn_date >= '2030-01-01' AND txn_date < '2031-01-01'`);
    await pool.query(`DELETE FROM budget_categories WHERE name LIKE 'X-%'`);
    await pool.query(`DELETE FROM budget_account_labels WHERE account LIKE 'X %'`);
    await pool.query(`DELETE FROM budget_labels WHERE name LIKE 'X-%'`);
    if (created.length > 0) await pool.query('DELETE FROM books_batches WHERE batch_id = ANY($1::text[])', [created]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    batches = new BatchStore(pool);
    store = new ExpenseStore(pool, 'America/Toronto', () => new Date('2030-03-15T12:00:00Z'));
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
      await spend(office, '2030-03-02', -10_000);
      await spend(office, '2030-03-20', 2_500);                       // a refund
      await spend(office, '2030-03-04', -300, 'X Other Card');
      await spend(travel, '2030-03-05', -4_000);
      await spend(office, '2030-04-01', -700);
      await spend(home, '2030-03-06', -999);

      await Promise.all([store.refresh(), store.refresh(), store.refresh(), store.refresh()]);
      const all = await reports();
      expect(all.map(r => [r.periodStart, r.periodEnd, r.location.id, r.label?.name, r.totalCents, r.lineCount]).sort()).toEqual([
        ['2030-03-01', '2030-03-31', 'loc-a', 'X-One', 7_500, 2],
        ['2030-03-01', '2030-03-31', 'loc-a', 'X-Two', 300, 1],
        ['2030-03-01', '2030-03-31', 'loc-b', 'X-One', 4_000, 1],
        ['2030-04-01', '2030-04-30', 'loc-a', 'X-One', 700, 1],
      ]);
      expect(all.every(r => r.state === 'draft')).toBe(true);
      const march = await store.report(all.find(r => r.totalCents === 7_500)!.id);
      expect(march).toMatchObject({ vendor: at('ven-One'), billDate: '2030-03-20', ownVendor: false });
      expect(march.lines.map(l => l.amountCents)).toEqual([10_000, -2_500]);
      expect(march.lines[0]).toMatchObject({ expenseAccount: at('acc-1'), taxCode: at('tax-1'), qboClass: at('cls-1') });
    });

    it('starts with the current month until the owner moves the start back', async () => {
      const office = await category('Office');
      await spend(office, '2030-02-27', -100);
      await spend(office, '2030-03-01', -200);
      const first = await store.refresh();
      expect(first.settings).toEqual({ frequency: 'monthly', startDate: '2030-03-01' });
      expect(first.reports.map(r => r.totalCents)).toEqual([200]);
      await store.saveSettings({ frequency: 'monthly', startDate: '2030-02-01' });
      expect((await reports()).map(r => r.totalCents)).toEqual([100, 200]);
      await expect(store.saveSettings({ frequency: 'daily', startDate: '2030-02-01' })).rejects.toMatchObject({ kind: 'invalid' });
      await expect(store.saveSettings({ frequency: 'monthly', startDate: '2030-02-30' })).rejects.toMatchObject({ kind: 'invalid' });
    });

    it('says which categories lack a location and which accounts lack a label', async () => {
      const ready = await category('Office');
      const nowhere = await category('Nowhere', {});
      await spend(ready, '2030-03-02', -100, 'X Plain Card');
      await spend(nowhere, '2030-03-02', -100);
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
      const kept = await spend(office, '2030-03-02', -100);
      const moving = await spend(office, '2030-03-03', -200);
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
      await spend(office, '2030-03-02', -100);
      const other = await spend(office, '2030-03-03', -200);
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
      expect(now.map(r => [r.periodStart, r.totalCents])).toEqual([['2030-03-01', 100], ['2030-04-01', 200]]);
      line = (await store.report(now[1]!.id)).lines[0]!;
      expect(line.moved).toBe(true);
      await store.moveLine(now[1]!.id, line.id, 'back');
      now = await reports();
      expect(now.map(r => [r.periodStart, r.totalCents])).toEqual([['2030-03-01', 300]]);
    });

    it('regroups drafts when the frequency changes, and leaves submitted reports alone', async () => {
      const office = await category('Office');
      await label('One', 'X Card');
      await spend(office, '2030-03-06', -100);
      await spend(office, '2030-03-14', -200);
      await store.saveSettings({ frequency: 'weekly', startDate: '2030-03-01' });
      let all = await reports();
      expect(all.map(r => [r.periodStart, r.totalCents])).toEqual([['2030-03-04', 100], ['2030-03-11', 200]]);
      await submit(all[0]!.id);
      const line = (await store.report(all[1]!.id)).lines[0]!;
      await store.updateLine(all[1]!.id, line.id, { memo: 'kept' });
      await store.updateReport(all[1]!.id, { vendor: at('ven-own'), billDate: '2030-03-31' });
      await store.saveSettings({ frequency: 'monthly', startDate: '2030-03-01' });
      all = await reports();
      expect(all.map(r => [r.periodStart, r.state, r.totalCents])).toEqual([['2030-03-01', 'draft', 200], ['2030-03-04', 'submitted', 100]]);
      const regrouped = await store.report(all[0]!.id);
      expect(regrouped.lines[0]!.memo).toBe('kept');
      expect(regrouped).toMatchObject({ vendor: at('ven-One'), ownVendor: false, ownBillDate: false });
    });
  });

  describe('split transactions (ADR-094)', () => {
    const budget = () => new BudgetStore(pool);
    const part = (categoryId: string, amountCents: number) => ({ categoryId, amountCents });
    const linesOf = async () => (await Promise.all((await reports()).map(r => store.report(r.id)))).flatMap(r => r.lines);

    it('puts each company part of a split on its own line, at the part\'s amount, and follows the split as it changes', async () => {
      const office = await category('Office');
      const meals = await category('Meals', { ...FILLED, location: at('loc-b'), expenseAccount: at('acc-2') });
      const home = await category('Home', null);
      const shop = await spend(office, '2030-03-02', -10000);
      expect((await reports()).map(r => [r.location.id, r.totalCents])).toEqual([['loc-a', 10000]]);
      const whole = (await linesOf())[0]!;
      expect(whole.splitPart).toBe(false);

      await budget().split(shop, [part(office, -6000), part(meals, -3000), part(home, -1000)]);
      expect((await reports()).map(r => [r.location.id, r.totalCents]).sort()).toEqual([['loc-a', 6000], ['loc-b', 3000]]);
      let lines = await linesOf();
      expect(lines.map(l => [l.categoryName, l.amountCents, l.splitPart]).sort()).toEqual([['X-Meals', 3000, true], ['X-Office', 6000, true]]);
      // The whole transaction's line went: it is a new line now.
      expect(lines.some(l => l.id === whole.id)).toBe(false);

      // A part's line keeps what the owner chose on it while the split changes around it.
      const officeLine = lines.find(l => l.categoryName === 'X-Office')!;
      const [loca] = (await reports()).filter(r => r.location.id === 'loc-a');
      await store.updateLine(loca!.id, officeLine.id, { memo: 'printer paper' });
      await budget().split(shop, [part(office, -7000), part(home, -3000)]);
      lines = await linesOf();
      expect(lines.map(l => [l.id, l.amountCents, l.memo])).toEqual([[officeLine.id, 7000, 'printer paper']]);

      // Unsplit, it waits for a category and is no expense.
      await budget().unsplit(shop);
      expect(await reports()).toEqual([]);
    });

    it('counts a split transaction once among those needing a location or a label', async () => {
      const nowhere = await category('Nowhere', {});
      const also = await category('Also nowhere', {});
      const shop = await spend(nowhere, '2030-03-02', -100, 'X Plain Card');
      await budget().split(shop, [part(nowhere, -60), part(also, -40)]);
      const page = await store.refresh();
      expect(page.attention.noLocation.map(c => [c.name, c.transactions]).sort()).toEqual([['X-Also nowhere', 1], ['X-Nowhere', 1]]);
      const ready = await category('Ready');
      await budget().split(shop, [part(ready, -60), part(also, -40)]);
      expect((await store.refresh()).attention.unlabelled).toEqual([{ account: 'X Plain Card', transactions: 1 }]);
    });

    it('leaves off the whole transaction from a part, and flags a submitted part whose split changed', async () => {
      const office = await category('Office');
      const meals = await category('Meals');
      const home = await category('Home', null);
      await label('One', 'X Card');
      const shop = await spend(office, '2030-03-02', -10000);
      await budget().split(shop, [part(office, -6000), part(meals, -4000)]);
      let [draft] = await reports();
      expect(draft!.totalCents).toBe(10000);
      const first = (await store.report(draft!.id)).lines[0]!;
      await store.leaveOff(draft!.id, first.id);
      let page = await store.refresh();
      expect(page.reports).toEqual([]);
      expect(page.leftOff).toMatchObject([{ transactionId: shop, amountCents: 10000 }]);
      await store.restore(shop);

      [draft] = await reports();
      await submit(draft!.id);
      await budget().split(shop, [part(office, -5000), part(home, -5000)]);
      const report = await store.report(draft!.id);
      expect(report.lines.map(l => [l.categoryName, l.changes]).sort()).toEqual([
        ['X-Meals', ['Its split changed', 'No longer a company expense']],
        ['X-Office', ['Its split changed']],
      ]);
      page = await store.refresh();
      expect(page.reports.find(r => r.id === draft!.id)!.changedCount).toBe(2);
      // The submitted lines stay as submitted; nothing new is owed for the office part already reported.
      expect(page.reports.map(r => [r.state, r.totalCents])).toEqual([['submitted', 10000]]);
    });
  });

  describe('submitting', () => {
    it('needs a payee, a total above zero, every QuickBooks choice and the lines the owner saw', async () => {
      const bare = await category('Bare', { location: at('loc-a') });
      await spend(bare, '2030-03-02', -100);
      const [draft] = await reports();
      const seen = async () => (await store.report(draft!.id)).lines.map(l => l.id);
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('who is paid');
      await store.updateReport(draft!.id, { vendor: at('ven-own') });
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('expense account');
      await store.saveCategory(bare, { expenseAccount: at('acc-1'), taxCode: at('tax-1') });
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('class');
      await store.saveCategory(bare, { qboClass: at('cls-1') });

      const before = await seen();
      await spend(bare, '2030-03-03', -50);
      await expect(store.submit(draft!.id, before)).rejects.toMatchObject({ kind: 'conflict' });
      const refund = await spend(bare, '2030-03-04', 500);
      await expect(store.submit(draft!.id, [...await seen(), 'x'])).rejects.toMatchObject({ kind: 'conflict' });
      await store.refresh();
      await expect(store.submit(draft!.id, await seen())).rejects.toThrow('above zero');
      const refundLine = (await store.report(draft!.id)).lines.find(l => l.transactionId === refund)!;
      await store.leaveOff(draft!.id, refundLine.id);
      await store.submit(draft!.id, await seen());
      expect(await store.report(draft!.id)).toMatchObject({ state: 'submitted', totalCents: 150, outstandingCents: 150, billDate: '2030-03-03', vendor: at('ven-own') });
    });

    it('fixes the report, flags later budget changes, and sends late expenses to the next open report', async () => {
      const office = await category('Office');
      const home = await category('Home', null);
      await label('One', 'X Card');
      const first = await spend(office, '2030-03-10', -100);
      const [draft] = await reports();
      await submit(draft!.id);

      await store.saveCategory(office, { taxCode: at('tax-later') });
      let report = await store.report(draft!.id);
      expect(report.lines[0]).toMatchObject({ taxCode: at('tax-1'), changes: [] });          // what it was submitted with
      const lineId = report.lines[0]!.id;
      await expect(store.updateLine(draft!.id, lineId, { memo: 'late' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(store.updateReport(draft!.id, { billDate: '2030-03-31' })).rejects.toMatchObject({ kind: 'conflict' });
      await expect(store.leaveOff(draft!.id, lineId)).rejects.toMatchObject({ kind: 'conflict' });
      await store.updateLine(draft!.id, lineId, { receiptKept: true });
      // The database refuses too, whoever asks.
      await expect(pool.query('UPDATE expense_report_lines SET amount_cents = 1 WHERE id = $1', [lineId])).rejects.toThrow('submitted');
      await expect(pool.query('DELETE FROM expense_report_lines WHERE id = $1', [lineId])).rejects.toThrow('submitted');
      await expect(pool.query('DELETE FROM expense_reports WHERE id = $1', [draft!.id])).rejects.toThrow('submitted');

      await spend(office, '2030-03-11', -40);                                                // arrives after March went in
      await pool.query('UPDATE budget_transactions SET category_id = $2 WHERE id = $1', [first, home]);
      const all = await reports();
      expect(all.map(r => [r.periodStart, r.state, r.totalCents, r.changedCount]))
        .toEqual([['2030-03-01', 'submitted', 100, 1], ['2030-04-01', 'draft', 40, 0]]);
      report = await store.report(draft!.id);
      expect(report.lines[0]!.changes).toEqual(['Its budget category changed', 'No longer a company expense']);
      expect(report.lines[0]!.receiptKept).toBe(true);
    });

    it('can be reopened, which takes the late expenses back and the current QuickBooks choices', async () => {
      const office = await category('Office');
      await label('One', 'X Card');
      await spend(office, '2030-03-10', -100);
      const [draft] = await reports();
      await submit(draft!.id);
      await spend(office, '2030-03-11', -40);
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
      await expect(payments.addManual(april, { amountCents: 100, paidOn: '2030-04-20' })).rejects.toThrow('Submit');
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
      await expect(payments.addManual(april, { amountCents: 2_500, paidOn: '2030-04-05' })).rejects.toMatchObject({ warnings: [{ kind: 'duplicate' }] });
      await payments.addManual(april, { amountCents: 2_500, paidOn: '2030-04-05', note: 'cheque', confirm: ['duplicate'] });
      await payments.addManual(april, { amountCents: 900, paidOn: '2030-04-09' });
      expect(await store.report(april)).toMatchObject({ paidCents: 3_400 });
      await expect(payments.addManual(april, { amountCents: 100, paidOn: 'soon' })).rejects.toMatchObject({ kind: 'invalid' });
    });

    it('stays within the totals when payments arrive together', async () => {
      const march = await owed(10_000, '03');
      const april = await owed(10_000, '04');
      const may = await owed(10_000, '05');
      const batch = await push([out('p1', '-100.00')]);
      // Each fits the report alone; together they do not.
      const manual = await Promise.allSettled([6_000, 7_000].map((c, i) => payments.addManual(march, { amountCents: c, paidOn: `2030-04-1${i}` })));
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

  describe('transfers', () => {
    it('keeps a transaction on a submitted report from being labelled a transfer, and drops it from a draft', async () => {
      const office = await category('Office');
      await label('One', 'X Card');
      const first = await spend(office, '2030-03-02', -100);
      const second = await spend(office, '2030-04-02', -200);
      const t = new TransferStore(pool, new BudgetStore(pool));
      const [march] = await reports();
      await submit(march!.id);
      const { number } = await store.report(march!.id);
      await expect(t.label(first, { account: null })).rejects.toThrow(`submitted expense report #${number}`);
      await t.label(second, { account: null });
      expect((await reports()).map(r => r.totalCents)).toEqual([100]);
    });
  });

  describe('sending to QuickBooks', () => {
    type Entry = Record<string, unknown> & { Id: string; Line?: Array<{ Amount: number; DetailType?: string; LinkedTxn?: Array<{ TxnId: string; TxnType: string }> }> };

    /** A QuickBooks that keeps what is posted to it, and can be made to misbehave once. */
    class FakeQbo {
      entries: Record<string, Entry[]> = {
        Account: [{ Id: '35', Name: 'Chequing', FullyQualifiedName: 'Chequing' }, { Id: '36', Name: 'Visa', FullyQualifiedName: 'Visa' }],
        CompanyInfo: [{ Id: '1', CompanyName: 'Invented Company' }],
      };
      posts: Array<{ path: string; requestid: string; body: Record<string, unknown> }> = [];
      next: 'lost_reply' | 'lost_request' | 'refuse' | 'conflict' | 'timed_out' | 'adds_tax' | null = null;
      realm = 'company-1';
      /** Runs before a read whose query it matches, once. */
      onRead: { query: RegExp; run: () => Promise<unknown> } | null = null;
      /** Runs while a write is in flight. */
      during: (() => Promise<unknown>) | null = null;
      signals: Array<AbortSignal | undefined> = [];
      private id = 100;

      add(entity: string, entry: Record<string, unknown>): Entry {
        const made = { ...entry, Id: String(this.id++) } as Entry;
        (this.entries[entity] ??= []).push(made);
        return made;
      }

      status = async () => ({ configured: true, connected: true, environment: 'production' as const, realmId: this.realm });

      api = async (method: 'GET' | 'POST', path: string, params: Record<string, string> = {}, body?: unknown, signal?: AbortSignal): Promise<unknown> => {
        if (method === 'GET') {
          const q = params['query']!;
          const hook = this.onRead;
          if (hook?.query.test(q)) {
            this.onRead = null;
            await hook.run();
          }
          const entity = /from (\w+)/.exec(q)![1]!;
          let rows = this.entries[entity] ?? [];
          for (const [, field, op, value] of q.matchAll(/(\w+) (=|>=|<=) '([^']*)'/g)) {
            rows = rows.filter(r => {
              const v = String(r[field!] ?? '');
              return op === '=' ? v === value : op === '>=' ? v >= value! : v <= value!;
            });
          }
          return { QueryResponse: { [entity]: structuredClone(rows) } };
        }
        const entity = path === 'bill' ? 'Bill' : path === 'billpayment' ? 'BillPayment' : null;
        if (!entity) throw new Error(`unexpected write to ${path}`);
        const sent = body as Record<string, unknown> & { Line: Entry['Line'] };
        this.posts.push({ path, requestid: params['requestid']!, body: sent });
        this.signals.push(signal);
        await this.during?.();
        this.during = null;
        const how = this.next;
        this.next = null;
        if (how === 'lost_request') throw new Error('socket hang up');
        if (how === 'refuse') throw new QboApiError(400, 'A business validation error has occurred');
        if (how === 'conflict' || how === 'timed_out') throw new QboApiError(how === 'conflict' ? 409 : 408, 'Another request is in progress');
        const sum = sent.Line!.reduce((n, l) => n + Math.round(l.Amount * 100), 0) / 100;
        const total = how === 'adds_tax' ? Math.round(sum * 113) / 100 : sum;
        const made = this.add(entity, { ...structuredClone(sent), TotalAmt: total, ...(entity === 'Bill' ? { Balance: total } : {}) });
        if (entity === 'BillPayment') {
          for (const l of sent.Line!) {
            const bill = this.entries['Bill']!.find(b => b.Id === l.LinkedTxn![0]!.TxnId)!;
            bill['Balance'] = Math.round((Number(bill['Balance']) - l.Amount) * 100) / 100;
          }
        }
        if (how === 'lost_reply') throw new Error('socket hang up');
        return { [entity]: structuredClone(made) };
      };
    }

    const LISTS: QboLists = {
      connected: true, message: null,
      locations: [at('loc-a'), at('loc-b')], classes: [at('cls-1')], expenseAccounts: [at('acc-1')], taxCodes: [at('tax-1')],
      vendors: [at('ven-Owed 03'), at('ven-Owed 04'), at('ven-Owed 05'), at('ven-same')],
      paymentAccounts: [{ id: '35', name: 'Chequing', card: false }, { id: '36', name: 'Visa', card: true }],
    };
    let qbo: FakeQbo;
    let sender: ExpenseSender;
    let clock: number;
    let lists: QboLists;
    beforeEach(() => {
      qbo = new FakeQbo();
      clock = Date.parse('2030-06-01T12:00:00Z');
      lists = structuredClone(LISTS);
      sender = new ExpenseSender({
        pool, qbo, reports: store, lists: { lists: async () => lists },
        serviceAccounts: async () => [{ id: 'x-chequing', name: 'Chequing', kind: 'chequing', qbo_account: 'Chequing' }],
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as never,
        now: () => new Date(clock),
      });
    });

    const confirmAll = (p: SendPreview) => p.warnings.map(w => w.kind);
    const sendBill = async (id: string) => {
      const p = await sender.previewBill(id);
      await sender.sendBill(id, { hash: p.hash, confirm: confirmAll(p) });
    };
    const firstPayment = async (id: string) => (await store.report(id)).payments[0]!;

    it('previews a bill without writing, then sends exactly it, once', async () => {
      const office = await category('Office');
      await label('One', 'X Card', 'ven-same');
      await spend(office, '2030-03-02', -11_300, 'X Card', 'Invented Hardware');
      await spend(office, '2030-03-09', 1_130, 'X Card', 'Invented Refund');
      const [draft] = await reports();
      await expect(sender.previewBill(draft!.id)).rejects.toThrow('Submit the report');
      await submit(draft!.id);

      const preview = await sender.previewBill(draft!.id);
      expect(qbo.posts).toEqual([]);
      expect(preview).toMatchObject({ company: 'Invented Company', environment: 'production', totalCents: 10_170, blockers: [], warnings: [] });
      expect(preview.location).toBe('Name loc-a');
      expect(preview.payload).toMatchObject({
        VendorRef: { value: 'ven-same' }, DepartmentRef: { value: 'loc-a' }, TxnDate: '2030-03-09', GlobalTaxCalculation: 'TaxInclusive',
        Line: [
          { Amount: 113, AccountBasedExpenseLineDetail: { AccountRef: { value: 'acc-1' }, TaxCodeRef: { value: 'tax-1' }, ClassRef: { value: 'cls-1' } } },
          { Amount: -11.3 },
        ],
      });
      expect(preview.docNumber.length).toBeLessThanOrEqual(21);
      expect(JSON.stringify(preview.payload)).not.toContain('X Card');             // the household account name stays out of the books

      await expect(sender.sendBill(draft!.id, { hash: 'old' })).rejects.toThrow('changed since the preview');
      expect(qbo.posts).toEqual([]);
      const both = await Promise.allSettled([1, 2].map(() => sender.sendBill(draft!.id, { hash: preview.hash })));
      expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(qbo.posts).toHaveLength(1);
      expect(qbo.posts[0]!.body).toEqual(preview.payload);
      expect(await store.report(draft!.id)).toMatchObject({ billStatus: 'sent', bill: { status: 'sent', linked: false, problem: null } });
      await expect(sender.previewBill(draft!.id)).rejects.toThrow('already been sent');
    });

    it('will not send what QuickBooks no longer offers, and asks about a bill that looks entered by hand', async () => {
      const march = await owed(5_000);
      lists.classes = [];
      const blocked = await sender.previewBill(march);
      expect(blocked).toMatchObject({ payload: null, hash: null });
      expect(blocked.blockers[0]).toContain('class Name cls-1');
      await expect(sender.sendBill(march, { hash: null })).rejects.toThrow('No longer in QuickBooks');
      lists = structuredClone(LISTS);
      qbo.add('Bill', { VendorRef: { value: 'ven-Owed 03' }, TotalAmt: 50, TxnDate: '2030-03-20' });
      const p = await sender.previewBill(march);
      await expect(sender.sendBill(march, { hash: p.hash })).rejects.toMatchObject({ warnings: [{ kind: 'similar_bill' }] });
      expect(qbo.posts).toEqual([]);
      await sender.sendBill(march, { hash: p.hash, confirm: ['similar_bill'] });
      expect(qbo.posts).toHaveLength(1);
    });

    it('flags a bill QuickBooks recorded differently, holds its payments, and allows another once it is removed there', async () => {
      const march = await owed(10_000);
      await payments.addManual(march, { amountCents: 10_000, paidOn: '2030-04-02' });
      qbo.next = 'adds_tax';
      await sendBill(march);
      let report = await store.report(march);
      expect(report.bill).toMatchObject({ status: 'mismatch' });
      expect(report.bill!.problem).toContain('$113.00, not $100.00');
      await expect(sender.previewPayment(march, report.payments[0]!.id, {})).rejects.toThrow('must be in QuickBooks and match');
      await expect(sender.discard(report.bill!.id)).rejects.toThrow('remove it there');
      await expect(store.reopen(march)).rejects.toThrow();

      qbo.entries['Bill'] = [];
      await sender.refresh(march);
      report = await store.report(march);
      expect(report.bill).toMatchObject({ status: 'gone' });
      await sender.discard(report.bill!.id);
      await sendBill(march);
      expect((await store.report(march)).bill).toMatchObject({ status: 'sent' });
      expect(qbo.posts[1]!.requestid).not.toBe(qbo.posts[0]!.requestid);
    });

    it('never assumes after a lost answer: it looks first, and a retry cannot make a second bill', async () => {
      const march = await owed(10_000, '03');
      qbo.next = 'lost_reply';                                   // QuickBooks made it, the answer never arrived
      await expect(sendBill(march)).rejects.toThrow('Check QuickBooks');
      let bill = (await store.report(march)).bill!;
      expect(bill.status).toBe('unclear');
      await expect(sender.previewBill(march)).rejects.toThrow('already been sent');
      await sender.check(bill.id);
      expect((await store.report(march)).bill).toMatchObject({ status: 'sent', problem: null });
      expect(qbo.entries['Bill']).toHaveLength(1);

      const april = await owed(7_000, '04');
      qbo.next = 'lost_request';                                 // it never got there
      await expect(sendBill(april)).rejects.toThrow('Check QuickBooks');
      bill = (await store.report(april)).bill!;
      await sender.check(bill.id);
      expect((await store.report(april)).bill!.problem).toContain('Not found');
      await expect(sender.discard(bill.id)).rejects.toThrow('two minutes');
      clock += SETTLE_MS;
      await sender.discard(bill.id);
      await sendBill(april);                                     // previewed and checked afresh
      expect((await store.report(april)).bill).toMatchObject({ status: 'sent' });
      const aprils = qbo.posts.slice(-2);
      expect(aprils[1]!.requestid).toBe(aprils[0]!.requestid);   // the same entry keeps its request id
      expect(qbo.signals.at(-1)).toBeInstanceOf(AbortSignal);    // and the write is bounded in time
      expect(qbo.entries['Bill']).toHaveLength(2);

      const may = await owed(3_000, '05');
      qbo.next = 'lost_reply';
      await expect(sendBill(may)).rejects.toThrow();
      clock += SETTLE_MS;
      const posted = qbo.posts.length;
      await expect(sender.discard((await store.report(may)).bill!.id)).rejects.toThrow('now recorded');
      expect(qbo.posts).toHaveLength(posted);
    });

    it('says so if an attempt is dropped while its write is still in flight', async () => {
      const march = await owed(10_000);
      qbo.during = async () => {
        clock += SETTLE_MS;
        await sender.discard((await store.report(march)).bill!.id);   // another window, finding nothing yet
      };
      await expect(sendBill(march)).rejects.toThrow('the attempt was dropped here');
      expect((await store.report(march)).bill).toBeNull();
      const again = await sender.previewBill(march);                  // which finds it, and only records it
      expect(again.notes[0]).toContain('already in QuickBooks');
      await sender.sendBill(march, { hash: again.hash });
      expect(qbo.posts).toHaveLength(1);
    });

    it('gives a changed entry a new request id', async () => {
      const march = await owed(10_000);
      qbo.next = 'lost_request';
      await expect(sendBill(march)).rejects.toThrow();
      clock += SETTLE_MS;
      await sender.discard((await store.report(march)).bill!.id);
      await store.reopen(march);
      await store.updateReport(march, { billDate: '2030-03-31' });
      await submit(march);
      await sendBill(march);
      expect(qbo.posts[1]!.requestid).not.toBe(qbo.posts[0]!.requestid);
    });

    it('notices a bill recoded or redated in QuickBooks, and will not pay it', async () => {
      const march = await owed(10_000);
      await payments.addManual(march, { amountCents: 10_000, paidOn: '2030-04-02' });
      await sendBill(march);
      const held = qbo.entries['Bill']![0] as unknown as { Line: Array<{ AccountBasedExpenseLineDetail: { ClassRef: { value: string } } }> };
      held.Line[0]!.AccountBasedExpenseLineDetail.ClassRef.value = 'other';
      const preview = await sender.previewPayment(march, (await firstPayment(march)).id, { accountId: '35' });
      expect(preview.payload).toBeNull();
      expect(preview.blockers[0]).toContain('changed in QuickBooks');
      await sender.refresh(march);
      expect((await store.report(march)).bill!.problem).toContain('account, tax code or class differs');
    });

    it('counts one QuickBooks payment against several here, and never more than it paid', async () => {
      const march = await owed(10_000, '03', 'ven-same');
      const april = await owed(8_000, '04', 'ven-same');
      await payments.addManual(march, { amountCents: 10_000, paidOn: '2030-05-02' });
      await payments.addManual(april, { amountCents: 8_000, paidOn: '2030-05-02' });
      await sendBill(march);
      await sendBill(april);
      const [marchBill, aprilBill] = qbo.entries['Bill']!.map(b => b.Id);
      const one = qbo.add('BillPayment', {
        TxnDate: '2030-05-02', TotalAmt: 180, VendorRef: { value: 'ven-same' }, PayType: 'Check', CheckPayment: { BankAccountRef: { value: '35' } },
        Line: [{ Amount: 100, LinkedTxn: [{ TxnId: marchBill, TxnType: 'Bill' }] }, { Amount: 80, LinkedTxn: [{ TxnId: aprilBill, TxnType: 'Bill' }] }],
      });
      for (const b of qbo.entries['Bill']!) b['Balance'] = 0;
      for (const id of [march, april]) await sender.link(id, (await firstPayment(id)).id, { qboId: one.Id });
      for (const id of [march, april]) {
        await sender.refresh(id);
        expect((await firstPayment(id)).send).toMatchObject({ status: 'sent', linked: true, problem: null });
      }
      // The same money cannot be counted a second time.
      const may = await owed(10_000, '05', 'ven-same');
      await payments.addManual(may, { amountCents: 10_000, paidOn: '2030-05-02', confirm: ['duplicate'] });
      await sendBill(may);
      const mayPayment = (await firstPayment(may)).id;
      expect((await sender.previewPayment(may, mayPayment, { accountId: '35' })).links).toEqual([]);
      await expect(sender.link(may, mayPayment, { qboId: one.Id })).rejects.toThrow('already counted');
    });

    it('blocks money still booked on its day, asks about other days, and heeds what the books say now', async () => {
      const march = await owed(10_000, '03', 'ven-same');
      const first = out('p1', '-100.00');
      const batch = await push([first]);
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000 });
      await sendBill(march);
      const pid = (await firstPayment(march)).id;
      const look = () => sender.previewPayment(march, pid, { accountId: '35' });
      expect((await look()).warnings).toEqual([]);
      const before = (await look()).hash;
      await push([{ ...first, id: 'q1', qbo_status: 'already booked' }]);        // a later run found it
      expect((await look()).warnings.map(w => w.kind)).toEqual(['was_booked']);

      const week = qbo.add('Purchase', { TxnDate: '2030-04-09', TotalAmt: 100, AccountRef: { value: '35' } });
      let preview = await look();
      expect(preview).toMatchObject({ blockers: [], warnings: [{ kind: 'maybe_booked' }] });
      expect(preview.warnings[0]!.message).toContain(`Purchase ${week.Id}`);
      expect(preview.hash).not.toBe(before);                                      // what must be confirmed is part of what was seen
      qbo.add('Purchase', { TxnDate: '2030-04-05', TotalAmt: 100, AccountRef: { value: '35' } });
      preview = await look();
      expect(preview.payload).toBeNull();
      expect(preview.blockers[0]).toContain('still holds this money');
    });

    it('blocks a payment the books agent reports having posted, and asks about one it was only handed', async () => {
      const march = await owed(100_000, '03');
      const batch = await push([out('posted', '-100.00'), out('handed', '-70.00')]);
      await batches.decide(batch, ['posted', 'handed'], 'approved');
      await offered(batch);
      await batches.recordResults(batch, { posted: { status: 'posted', qbo_id: '900', entity: 'Purchase' } });
      await batches.decide(batch, ['handed'], 'pending');
      await payments.applyBankRow(march, { batchId: batch, rowId: 'posted', amountCents: 10_000, confirm: ['already_booked'] });
      await payments.applyBankRow(march, { batchId: batch, rowId: 'handed', amountCents: 7_000, confirm: ['offered_to_agent'] });
      await sendBill(march);
      const all = (await store.report(march)).payments;
      const of = (cents: number) => all.find(p => p.amountCents === cents)!.id;
      qbo.entries['Purchase'] = [{ Id: '900', TxnDate: '2030-01-01', TotalAmt: 1 }];
      const preview = await sender.previewPayment(march, of(10_000), { accountId: '35' });
      expect(preview.payload).toBeNull();
      expect(preview.blockers[0]).toContain('posted this payment as Purchase 900');
      expect((await sender.previewPayment(march, of(7_000), { accountId: '35' })).warnings.map(w => w.kind)).toEqual(['was_offered']);
    });

    it('keeps nothing when QuickBooks refuses, and records a bill that is already there instead of sending another', async () => {
      const march = await owed(10_000);
      qbo.next = 'refuse';
      await expect(sendBill(march)).rejects.toThrow('nothing was created');
      expect((await store.report(march)).bill).toBeNull();
      const preview = await sender.previewBill(march);
      const payload = preview.payload as unknown as Record<string, unknown>;
      qbo.add('Bill', { ...payload, TotalAmt: 100, Balance: 100 });
      const again = await sender.previewBill(march);
      expect(again.notes[0]).toContain('already in QuickBooks');
      const before = qbo.posts.length;
      await sender.sendBill(march, { hash: again.hash });
      expect(qbo.posts).toHaveLength(before);
      expect((await store.report(march)).bill).toMatchObject({ status: 'sent' });
    });

    it('sends one bill payment for one bank payment, against each bill it repays', async () => {
      const march = await owed(10_000, '03', 'ven-same');
      const april = await owed(8_000, '04', 'ven-same');
      const batch = await push([out('p1', '-150.00', { account: 'x-chequing' })]);
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000 });
      await payments.applyBankRow(april, { batchId: batch, rowId: 'p1', amountCents: 4_000 });
      const pid = (await firstPayment(march)).id;
      await sendBill(march);
      const unbilled = `#${(await store.report(april)).number}`;
      await expect(sender.previewPayment(march, pid, {})).rejects.toThrow(unbilled);
      await sendBill(april);

      const preview = await sender.previewPayment(march, pid, {});
      expect(preview).toMatchObject({ accountId: '35', totalCents: 14_000, blockers: [], warnings: [] });    // paired by the books service
      expect(preview.bank).toMatchObject({ account: 'x-chequing', date: '2030-04-05', amountCents: 15_000 });
      expect(preview.notes.join(' ')).toContain('only the $140.00');
      expect(preview.payload).toMatchObject({
        PayType: 'Check', CheckPayment: { BankAccountRef: { value: '35' } }, TotalAmt: 140, TxnDate: '2030-04-05', DepartmentRef: { value: 'loc-a' },
        Line: [{ Amount: 100 }, { Amount: 40 }],
      });
      expect((await sender.previewPayment(march, pid, { accountId: '36' })).payload).toMatchObject({ PayType: 'CreditCard', CreditCardPayment: { CCAccountRef: { value: '36' } } });
      await expect(sender.sendPayment(march, pid, { accountId: '36', hash: preview.hash })).rejects.toThrow('changed since');
      await sender.sendPayment(march, pid, { accountId: '35', hash: preview.hash });
      expect(qbo.posts.map(p => p.path)).toEqual(['bill', 'bill', 'billpayment']);

      for (const id of [march, april]) expect((await firstPayment(id)).send).toMatchObject({ status: 'sent' });
      await expect(payments.remove(march, pid)).rejects.toThrow('in QuickBooks');
      await expect(pool.query('DELETE FROM expense_payments WHERE id = $1', [pid])).rejects.toThrow('in QuickBooks');
      await expect(pool.query('UPDATE expense_payments SET amount_cents = 1 WHERE id = $1', [pid])).rejects.toThrow('cannot be changed');
      await expect(sender.previewPayment(march, pid, {})).rejects.toThrow('already been sent');
      await expect(sender.discard((await store.report(march)).bill!.id)).rejects.toThrow('remove it there');

      // Paid directly in QuickBooks on top: noticed on refresh.
      await sender.refresh(april);
      expect((await store.report(april)).bill!.problem).toBeNull();
      qbo.entries['Bill']![1]!['Balance'] = 0;
      await sender.refresh(april);
      expect((await store.report(april)).bill!.problem).toContain('still owing');

      // Removed in QuickBooks: the payment can be released.
      qbo.entries['BillPayment'] = [];
      await sender.refresh(march);
      const sent = (await firstPayment(march)).send!;
      expect(sent.status).toBe('gone');
      await sender.discard(sent.id);
      expect((await firstPayment(march)).send).toBeNull();
      await payments.remove(march, pid);
    });

    it('leaves the location off a payment spanning two, and never overpays what QuickBooks says is owing', async () => {
      const march = await owed(10_000, '03', 'ven-same');
      const april = await owed(8_000, '04', 'ven-same', 'loc-b');
      const batch = await push([out('p1', '-180.00')]);
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000 });
      await payments.applyBankRow(april, { batchId: batch, rowId: 'p1', amountCents: 8_000 });
      await sendBill(march);
      await sendBill(april);
      const pid = (await firstPayment(march)).id;
      expect((await sender.previewPayment(march, pid, {})).payload).not.toHaveProperty('DepartmentRef');
      qbo.entries['Bill']![0]!['Balance'] = 20;
      const blocked = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(blocked.payload).toBeNull();
      expect(blocked.blockers[0]).toContain('only $20.00');

      // The same payment already there (a bill it has paid down): sending records it, whatever is still owing.
      qbo.add('BillPayment', {
        DocNumber: blocked.docNumber, PrivateNote: `x [curia:${blocked.docNumber}]`, TxnDate: '2030-04-05', TotalAmt: 180,
        VendorRef: { value: 'ven-same' }, CheckPayment: { BankAccountRef: { value: '35' } },
        Line: qbo.entries['Bill']!.map((b, i) => ({ Amount: i === 0 ? 100 : 80, LinkedTxn: [{ TxnId: b.Id, TxnType: 'Bill' }] })),
      });
      const there = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(there).toMatchObject({ blockers: [] });
      expect(there.notes[0]).toContain('already in QuickBooks');
      await sender.sendPayment(march, pid, { accountId: '35', hash: there.hash });
      expect(qbo.posts.map(p => p.path)).toEqual(['bill', 'bill']);
      expect((await firstPayment(april)).send).toMatchObject({ status: 'sent' });
    });

    it('will not send money QuickBooks already holds, and can link the payment that is there', async () => {
      const march = await owed(10_000);
      const batch = await push([out('p1', '-100.00', { qbo_status: 'already booked' })]);
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000, confirm: ['already_booked'] });
      await sendBill(march);
      const pid = (await firstPayment(march)).id;
      const asTransfer = qbo.add('Transfer', { TxnDate: '2030-04-05', Amount: 100, FromAccountRef: { value: '35' }, ToAccountRef: { value: '99' } });
      let preview = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(preview.payload).toBeNull();
      expect(preview.blockers[0]).toContain(`Transfer ${asTransfer.Id}`);

      qbo.entries['Transfer'] = [];                               // removed there: now it asks
      preview = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(preview.warnings.map(w => w.kind)).toEqual(['was_booked']);
      await expect(sender.sendPayment(march, pid, { accountId: '35', hash: preview.hash })).rejects.toMatchObject({ warnings: [{ kind: 'was_booked' }] });

      const billId = qbo.entries['Bill']![0]!.Id;
      const theirs = qbo.add('BillPayment', {
        TxnDate: '2030-04-05', TotalAmt: 100, VendorRef: { value: 'ven-Owed 03' }, PayType: 'Check', CheckPayment: { BankAccountRef: { value: '35' } },
        Line: [{ Amount: 100, LinkedTxn: [{ TxnId: billId, TxnType: 'Bill' }] }],
      });
      qbo.entries['Bill']![0]!['Balance'] = 0;
      preview = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(preview.links).toMatchObject([{ qboId: theirs.Id, totalCents: 10_000, account: 'Chequing', warnings: [] }]);
      await expect(sender.link(march, pid, { qboId: '999999' })).rejects.toThrow('does not pay');
      await expect(sender.link(march, pid, { qboId: "1' or '1'='1" })).rejects.toThrow('not a QuickBooks entry');
      await sender.link(march, pid, { qboId: theirs.Id });
      expect((await firstPayment(march)).send).toMatchObject({ status: 'sent', linked: true, qboId: theirs.Id });
      expect(qbo.posts.map(p => p.path)).toEqual(['bill']);
      await sender.refresh(march);
      expect((await firstPayment(march)).send).toMatchObject({ status: 'sent', problem: null });
      await sender.discard((await firstPayment(march)).send!.id);    // unlinking touches nothing in QuickBooks
      expect((await firstPayment(march)).send).toBeNull();
    });

    it('asks before sending money that looks booked, and sends a hand-entered payment from the account chosen', async () => {
      const march = await owed(10_000);
      await payments.addManual(march, { amountCents: 2_500, paidOn: '2030-04-10', note: 'cheque' });
      await sendBill(march);
      const pid = (await firstPayment(march)).id;
      expect((await sender.previewPayment(march, pid, {})).blockers).toEqual(['Choose the account it was paid from']);
      qbo.add('Purchase', { TxnDate: '2030-04-12', TotalAmt: 25, AccountRef: { value: '35' } });
      const preview = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(preview.warnings.map(w => w.kind)).toEqual(['maybe_booked']);
      await sender.sendPayment(march, pid, { accountId: '35', hash: preview.hash, confirm: ['maybe_booked'] });
      expect((await firstPayment(march)).send).toMatchObject({ status: 'sent' });
      // The next repayment from the same hand: nothing is suggested without a bank row.
      await payments.addManual(march, { amountCents: 1_000, paidOn: '2030-05-30' });
      const next = (await store.report(march)).payments.find(p => !p.send)!;
      expect((await sender.previewPayment(march, next.id, {})).accountId).toBeNull();
      const second = await sender.previewPayment(march, next.id, { accountId: '36' });
      await sender.sendPayment(march, next.id, { accountId: '36', hash: second.hash, confirm: confirmAll(second) });
      expect(qbo.posts.map(p => [p.path, p.body['PayType']])).toEqual([['bill', undefined], ['billpayment', 'Check'], ['billpayment', 'CreditCard']]);
    });

    it('asks before paying a bill QuickBooks shows as paid another way, on any date or account', async () => {
      const march = await owed(10_000);
      await payments.addManual(march, { amountCents: 4_000, paidOn: '2030-04-02' });
      await sendBill(march);
      const pid = (await firstPayment(march)).id;
      const bill = qbo.entries['Bill']![0]!;
      const theirs = qbo.add('BillPayment', {
        TxnDate: '2030-04-20', TotalAmt: 40, VendorRef: { value: 'ven-Owed 03' }, PayType: 'CreditCard', CreditCardPayment: { CCAccountRef: { value: '36' } },
        Line: [{ Amount: 40, LinkedTxn: [{ TxnId: bill.Id, TxnType: 'Bill' }] }],
      });
      bill['Balance'] = 60;
      const preview = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(preview.warnings.map(w => w.kind)).toEqual(['paid_there', 'could_be_there']);
      expect(preview.warnings[0]!.message).toContain('$60.00 still owing');
      expect(preview.links).toMatchObject([{ qboId: theirs.Id, account: 'Visa', bills: [{ amountCents: 4_000 }] }]);
      await expect(sender.sendPayment(march, pid, { accountId: '35', hash: preview.hash }))
        .rejects.toMatchObject({ warnings: [{ kind: 'paid_there' }, { kind: 'could_be_there' }] });
      // Linking it says how it differs, and waits to be told.
      await expect(sender.link(march, pid, { qboId: theirs.Id, accountId: '35' }))
        .rejects.toMatchObject({ warnings: [{ kind: 'link_date' }, { kind: 'link_account' }] });
      await sender.link(march, pid, { qboId: theirs.Id, accountId: '35', confirm: ['link_date', 'link_account'] });
      expect(qbo.posts.map(p => p.path)).toEqual(['bill']);
      expect((await firstPayment(march)).send).toMatchObject({ linked: true, qboId: theirs.Id });
    });

    it('names a payment already sent from here for the same money, and never says nothing is there', async () => {
      for (const found of ['MISSING', 'already booked']) {
        await wipe();
        qbo.entries['Bill'] = [];
        qbo.entries['BillPayment'] = [];
        const march = await owed(20_000);
        await payments.addManual(march, { amountCents: 10_000, paidOn: '2030-04-03' });
        await sendBill(march);
        const byHand = (await firstPayment(march)).id;
        const first = await sender.previewPayment(march, byHand, { accountId: '35' });
        await sender.sendPayment(march, byHand, { accountId: '35', hash: first.hash, confirm: confirmAll(first) });
        const entry = (await firstPayment(march)).send!.qboId;
        const batch = await push([out('p1', '-100.00', { qbo_status: found })]);
        await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000, confirm: ['already_booked', 'duplicate'] });
        const later = (await store.report(march)).payments.find(p => !p.send)!.id;
        // The same account, and another: either way it is said.
        for (const accountId of ['35', '36']) {
          const preview = await sender.previewPayment(march, later, { accountId });
          const ours = preview.warnings.find(w => w.kind === 'sent_from_here');
          expect(ours?.message).toContain(`BillPayment ${entry} on 2030-04-03`);
          if (accountId === '35') for (const w of preview.warnings) expect(w.message).not.toContain('No entry for the same amount');
          await expect(sender.sendPayment(march, later, { accountId, hash: preview.hash })).rejects.toMatchObject({ kind: 'conflict' });
        }
      }
    });

    it('keeps one QuickBooks payment from counting for both an attempt and another payment', async () => {
      const march = await owed(60_000);
      await payments.addManual(march, { amountCents: 30_000, paidOn: '2030-04-02' });
      await payments.addManual(march, { amountCents: 30_000, paidOn: '2030-04-02', confirm: ['duplicate'] });
      await sendBill(march);
      const [one, two] = (await store.report(march)).payments.map(p => p.id);
      const preview = await sender.previewPayment(march, one!, { accountId: '35' });
      qbo.next = 'lost_reply';
      await expect(sender.sendPayment(march, one!, { accountId: '35', hash: preview.hash, confirm: confirmAll(preview) })).rejects.toThrow('Check QuickBooks');
      const made = qbo.entries['BillPayment']![0]!;
      expect((await sender.previewPayment(march, two!, { accountId: '35' })).links).toEqual([]);
      await expect(sender.link(march, two!, { qboId: made.Id })).rejects.toThrow('another attempt');
      // Counted elsewhere all the same (as could happen before this was refused): checking the attempt says so.
      await pool.query(
        `INSERT INTO expense_sends (kind, vendor_id, status, linked, request_id, doc_number, payload, expected_cents, qbo_id)
         VALUES ('bill_payment', 'ven-Owed 03', 'sent', true, 'old-link', '', '{"bills":[]}', 30000, $1)`, [made.Id]);
      const attempt = (await store.report(march)).payments.find(p => p.id === one)!.send!;
      await sender.check(attempt.id);
      expect((await store.report(march)).payments.find(p => p.id === one)!.send!.problem).toContain('also counted');
    });

    it('learns what the agent posted and the books found, after a row was applied', async () => {
      const march = await owed(100_000);
      const found = out('p2', '-70.00');
      const batch = await push([out('p1', '-100.00'), found, out('never', '-5.00')]);
      await batches.decide(batch, ['p1'], 'approved');
      await offered(batch);
      await batches.decide(batch, ['p1'], 'pending');
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p1', amountCents: 10_000, confirm: ['offered_to_agent'] });
      await payments.applyBankRow(march, { batchId: batch, rowId: 'p2', amountCents: 7_000 });
      const reported = await batches.recordResults(batch, {
        p1: { status: 'posted', qbo_id: '900', entity: 'Purchase' }, never: { status: 'posted', qbo_id: '901', entity: 'Purchase' },
      });
      expect(reported).toEqual({ recorded: 1, ignored: ['never'] });                // never handed over
      await batches.upsertBatch(batch, {}, [{ ...found, qbo_status: 'already booked', description: 'Changed' }]);
      const now = (await batches.getBatch(batch)).rows.find(r => r.id === 'p2')!;
      expect(now.row).toMatchObject({ qbo_status: 'already booked' });
      expect(now.row['description']).toBe('ROW p2');                              // the rest of a held row stays

      await sendBill(march);
      qbo.entries['Purchase'] = [{ Id: '900', TxnDate: '2030-01-01', TotalAmt: 1 }];
      const all = (await store.report(march)).payments;
      const of = (cents: number) => all.find(p => p.amountCents === cents)!.id;
      expect((await sender.previewPayment(march, of(10_000), { accountId: '35' })).blockers[0]).toContain('Purchase 900');
      expect((await sender.previewPayment(march, of(7_000), { accountId: '35' })).warnings.map(w => w.kind)).toEqual(['was_booked']);
    });

    it('will not send a bill changed in another window while it was being sent', async () => {
      const march = await owed(10_000);
      const preview = await sender.previewBill(march);
      qbo.onRead = {
        query: /CompanyInfo/,                                     // the last thing the send reads before saving its attempt
        run: async () => {
          await store.reopen(march);
          const line = (await store.report(march)).lines[0]!;
          await store.updateLine(march, line.id, { memo: 'changed' });
          await submit(march);
        },
      };
      await expect(sender.sendBill(march, { hash: preview.hash })).rejects.toThrow('changed since the preview');
      expect(qbo.posts).toEqual([]);
      expect((await store.report(march)).bill).toBeNull();
    });

    it('gives the right reason on the first refresh after a payment is removed in QuickBooks', async () => {
      const march = await owed(10_000);
      await payments.addManual(march, { amountCents: 4_000, paidOn: '2030-04-02' });
      await sendBill(march);
      const pid = (await firstPayment(march)).id;
      const preview = await sender.previewPayment(march, pid, { accountId: '35' });
      await sender.sendPayment(march, pid, { accountId: '35', hash: preview.hash, confirm: confirmAll(preview) });
      qbo.entries['BillPayment'] = [];
      qbo.entries['Bill']![0]!['Balance'] = 100;
      await sender.refresh(march);
      expect((await firstPayment(march)).send).toMatchObject({ status: 'gone' });
      expect((await store.report(march)).bill).toMatchObject({ status: 'sent', problem: null });
    });

    it('keeps the request id when a retry cannot search, and when QuickBooks does not say no', async () => {
      const march = await owed(10_000);
      for (const how of ['conflict', 'timed_out'] as const) {
        qbo.next = how;
        await expect(sendBill(march)).rejects.toThrow('Check QuickBooks');
        expect((await store.report(march)).bill).toMatchObject({ status: 'unclear' });
        clock += SETTLE_MS;
        await sender.discard((await store.report(march)).bill!.id);
      }
      const preview = await sender.previewBill(march);
      let searches = 0;
      const failSecond = { query: /from Bill where DocNumber/, run: async (): Promise<void> => {
        if (++searches === 2) throw new Error('socket hang up');
        qbo.onRead = failSecond;                                  // the preview's own search passes
      } };
      qbo.onRead = failSecond;
      await expect(sender.sendBill(march, { hash: preview.hash })).rejects.toThrow('nothing was sent');
      await sendBill(march);
      expect(new Set(qbo.posts.map(p => p.requestid)).size).toBe(1);
    });

    it('keeps another company’s entry numbers apart from this one’s', async () => {
      const march = await owed(20_000);
      await payments.addManual(march, { amountCents: 10_000, paidOn: '2030-04-02' });
      await sendBill(march);
      const bill = qbo.entries['Bill']![0]!;
      const theirs = qbo.add('BillPayment', {
        TxnDate: '2030-04-02', TotalAmt: 100, VendorRef: { value: 'ven-Owed 03' }, PayType: 'Check', CheckPayment: { BankAccountRef: { value: '35' } },
        Line: [{ Amount: 100, LinkedTxn: [{ TxnId: bill.Id, TxnType: 'Bill' }] }],
      });
      bill['Balance'] = 100;
      // Another company happens to use the same ids for a payment recorded here.
      await pool.query(
        `INSERT INTO expense_sends (kind, vendor_id, status, linked, request_id, doc_number, payload, expected_cents, qbo_id, company_id)
         VALUES ('bill_payment', 'ven-Owed 03', 'sent', true, 'elsewhere', '', $1::jsonb, 10000, $2, 'company-2')`,
        [JSON.stringify({ bills: [{ billId: bill.Id, amountCents: 10_000 }] }), theirs.Id]);
      const pid = (await firstPayment(march)).id;
      const preview = await sender.previewPayment(march, pid, { accountId: '35' });
      expect(preview.links.map(l => l.qboId)).toEqual([theirs.Id]);
      expect(preview.warnings.map(w => w.kind)).not.toContain('sent_from_here');
      await sender.link(march, pid, { qboId: theirs.Id, accountId: '35' });
      await sender.refresh(march);
      expect((await firstPayment(march)).send).toMatchObject({ status: 'sent', problem: null });
    });

    it('sends a bill with no database connection to spare', async () => {
      const march = await owed(10_000);
      const narrow = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 2_000 });
      try {
        const one = new ExpenseSender({
          pool: narrow, qbo, reports: new ExpenseStore(narrow, 'America/Toronto'), lists: { lists: async () => lists },
          logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as never,
        });
        const preview = await one.previewBill(march);
        await one.sendBill(march, { hash: preview.hash });
        expect(qbo.posts).toHaveLength(1);
      } finally {
        await narrow.end();
      }
    });

    it('leaves alone what was sent to another QuickBooks company', async () => {
      const march = await owed(10_000);
      await payments.addManual(march, { amountCents: 10_000, paidOn: '2030-04-02' });
      await sendBill(march);
      const bill = (await store.report(march)).bill!;
      qbo.realm = 'company-2';
      const held = qbo.entries['Bill']!;
      qbo.entries['Bill'] = [];
      await expect(sender.refresh(march)).rejects.toThrow('another QuickBooks company');
      await expect(sender.discard(bill.id)).rejects.toThrow('another QuickBooks company');
      await expect(sender.previewPayment(march, (await firstPayment(march)).id, { accountId: '35' })).rejects.toThrow('another QuickBooks company');
      expect((await store.report(march)).bill).toMatchObject({ status: 'sent' });

      qbo.realm = 'company-1';
      qbo.entries['Bill'] = held;
      await pool.query('UPDATE expense_sends SET company_id = NULL');             // sent before companies were recorded
      await sender.refresh(march);
      expect((await pool.query('SELECT company_id FROM expense_sends')).rows).toEqual([{ company_id: 'company-1' }]);

      const april = await owed(5_000, '04');
      qbo.next = 'lost_request';
      await expect(sendBill(april)).rejects.toThrow();
      qbo.realm = 'company-2';
      await expect(sender.check((await store.report(april)).bill!.id)).rejects.toThrow('another QuickBooks company');
    });
  });
});
