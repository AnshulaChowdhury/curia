// Personal budgeting against real Postgres: the SQL behind the summary every screen reads. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import pg from 'pg';
import { BudgetError, BudgetStore } from '../../src/budget/budget-store.js';
import { LabelStore } from '../../src/budget/label-store.js';
import { AccountStore } from '../../src/budget/accounts-store.js';
import { ProposalStore } from '../../src/budget/proposal-store.js';
import { BudgetCategoriser } from '../../src/budget/categoriser.js';
import { RuleProposalStore } from '../../src/budget/rule-proposals.js';
import type { Logger } from '../../src/logger.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;

const txn = (over: Record<string, unknown> = {}) =>
  ({ account: 'chequing', date: '2031-03-10', payee: 'Invented Grocer', description: 'Invented', amountCents: -2500, ...over }) as never;

describeIf('budget store', () => {
  let pool: pg.Pool;
  let store: BudgetStore;

  // The years 2029 and 2031 keep these rows apart from anything real and from the bank-sync test (2032), which runs at
  // the same time; each test starts from empty tables it owns.
  const wipe = async () => {
    await pool.query(`DELETE FROM budget_transactions WHERE (txn_date >= '2029-01-01' AND txn_date < '2030-01-01') OR (txn_date >= '2031-01-01' AND txn_date < '2032-01-01')`);
    await pool.query(`DELETE FROM budget_categories WHERE name LIKE 'T-%'`);   // after their transactions: the key restricts
    await pool.query(`DELETE FROM budget_rules`);
    await pool.query(`DELETE FROM budget_labels WHERE name ILIKE 'T-S%'`);
    await pool.query(`DELETE FROM budget_rule_proposals WHERE conversation_id LIKE 't-rulep%'`);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    store = new BudgetStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  it('budgets by month, falling back to the usual amount, and counts only spending in the summary', async () => {
    const food = await store.createCategory({ name: 'T-Food', monthlyCents: 10000 });
    const pay = await store.createCategory({ name: 'T-Pay', kind: 'income' });
    await expect(store.createCategory({ name: 'T-Bad', kind: 'other' })).rejects.toMatchObject({ kind: 'invalid' });
    await store.setMonthAmount(food.id, '2031-04', 25000);
    await store.setMonthAmount(food.id, '2031-04', 20000);
    await store.setMonthAmount(pay.id, '2031-03', 500000);
    await expect(store.setMonthAmount(pay.id, '2031-13', 1)).rejects.toMatchObject({ kind: 'invalid' });
    await expect(store.setMonthAmount(pay.id, '2031-03', -1)).rejects.toMatchObject({ kind: 'invalid' });

    const plan = await store.plan('2031-03', 2);
    expect(plan.months).toEqual(['2031-03', '2031-04']);
    const row = (id: string) => plan.categories.find(c => c.categoryId === id)!;
    expect(row(food.id).amounts).toEqual([{ cents: 10000, own: false }, { cents: 20000, own: true }]);
    expect(row(pay.id)).toMatchObject({ kind: 'income', amounts: [{ cents: 500000, own: true }, { cents: null, own: false }] });

    const april = await store.summary('2031-04');
    expect(april.categories.find(c => c.categoryId === food.id)).toMatchObject({ budgetedCents: 20000 });
    expect(april.categories.some(c => c.categoryId === pay.id)).toBe(false);

    await store.setMonthAmount(food.id, '2031-04', null);
    expect((await store.summary('2031-04')).categories.find(c => c.categoryId === food.id)).toMatchObject({ budgetedCents: 10000 });
    await store.setMonthAmount(food.id, '2031-04', 1);
    await store.deleteCategory(food.id); // its month amounts go with it
    await store.archiveCategory(pay.id);
    await expect(store.setMonthAmount(pay.id, '2031-03', 1)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps open names unique, deletes only an empty category, and frees an archived name', async () => {
    const food = await store.createCategory({ name: 'T-Food', monthlyCents: 10000 });
    await expect(store.createCategory({ name: 't-food' })).rejects.toMatchObject({ kind: 'conflict' });
    const spare = await store.createCategory({ name: 'T-Spare' });
    await store.deleteCategory(spare.id);
    expect((await store.listCategories({ includeArchived: true })).some(c => c.id === spare.id)).toBe(false);
    await expect(store.deleteCategory(spare.id)).rejects.toMatchObject({ kind: 'not_found' });

    await store.addTransactions([txn({ categoryId: food.id, source: 'rule', ruleId: 'grocer' })]);
    await expect(store.deleteCategory(food.id)).rejects.toMatchObject({ kind: 'conflict', message: expect.stringContaining('Archive') });
    expect(await store.archiveCategory(food.id)).toMatchObject({ archived: true, transactionCount: 1 });
    await expect(store.archiveCategory(food.id)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(store.deleteCategory(food.id)).rejects.toMatchObject({ kind: 'conflict' });
    expect((await store.listCategories()).some(c => c.id === food.id)).toBe(false);
    const again = await store.createCategory({ name: 'T-Food' });          // the name is free again
    expect(again.sortOrder).toBeGreaterThan(food.sortOrder);
  });

  it('leaves an archived category its transactions and lets nothing new into it, whoever writes', async () => {
    const old = await store.createCategory({ name: 'T-Old' });
    const open = await store.createCategory({ name: 'T-Open' });
    await store.addTransactions([txn({ categoryId: old.id, source: 'agent_guess', confidence: 0.5 }), txn({ description: 'loose' })]);
    await store.archiveCategory(old.id);
    const [kept, loose] = await Promise.all([
      store.listTransactions({ month: '2031-03', categoryId: old.id }),
      store.listTransactions({ month: '2031-03' }).then(rows => rows.filter(r => r.categoryId === null)),
    ]);
    expect(kept).toHaveLength(1);
    await expect(store.categorise([loose[0]!.id], old.id)).rejects.toBeInstanceOf(BudgetError);
    await expect(store.addTransactions([txn({ description: 'new', categoryId: old.id, source: 'rule' })])).rejects.toMatchObject({ kind: 'conflict' });
    // Straight to the database, as a writer that skips the store's own check would.
    await expect(pool.query(`UPDATE budget_transactions SET category_id = $2, source = 'rule' WHERE id = $1`, [loose[0]!.id, old.id]))
      .rejects.toMatchObject({ constraint: 'budget_category_archived' });
    await store.categorise([kept[0]!.id], open.id);                        // moving one out is fine
    expect(await store.listTransactions({ month: '2031-03', categoryId: old.id })).toHaveLength(0);
  });

  it('shows an archived category only in months it has transactions, with its budget only for months already over', async () => {
    const c = await store.createCategory({ name: 'T-Gone', monthlyCents: 5000 });
    await store.addTransactions([
      txn({ categoryId: c.id, source: 'you', date: '2031-03-10', amountCents: -6000 }),
      txn({ categoryId: c.id, source: 'you', date: '2031-05-10', amountCents: -100, description: 'later' }),
    ]);
    await store.archiveCategory(c.id);
    await pool.query(`UPDATE budget_categories SET archived_at = '2031-05-15' WHERE id = $1`, [c.id]);
    const find = async (month: string) => (await store.summary(month)).categories.find(x => x.categoryId === c.id);
    expect(await find('2031-03')).toMatchObject({ archived: true, budgetedCents: 5000, spentCents: 6000, state: 'over' });
    expect(await find('2031-05')).toMatchObject({ archived: true, budgetedCents: null, spentCents: 100, state: 'no_budget' });
    expect(await find('2031-04')).toBeUndefined();
    expect((await store.summary('2031-03')).totals.spentCents).toBe(6000);
    expect((await store.summary('2031-03')).needsYou.overBudget).toBe(0);    // nothing the owner can act on
  });

  it('never adds the same transaction twice', async () => {
    expect(await store.addTransactions([txn(), txn()])).toEqual({ added: 1, duplicates: 1 });
    expect(await store.addTransactions([txn(), txn({ amountCents: -2600 })])).toEqual({ added: 1, duplicates: 1 });
  });

  it('summarises a month: spent against budget, income ignored, other months excluded', async () => {
    const food = await store.createCategory({ name: 'T-Food', monthlyCents: 10000 });
    const fun = await store.createCategory({ name: 'T-Fun', monthlyCents: 5000 });
    const free = await store.createCategory({ name: 'T-Free' });
    await store.addTransactions([
      txn({ categoryId: food.id, source: 'you', amountCents: -9000 }),                       // 90% of 100.00 -> near
      txn({ categoryId: food.id, source: 'you', amountCents: 400, description: 'refund' }),  // money in: not spending
      txn({ categoryId: fun.id, source: 'agent_guess', confidence: 0.7, amountCents: -6000 }), // over
      txn({ categoryId: free.id, source: 'rule', ruleId: 'r', amountCents: -100 }),
      txn({ amountCents: -300, description: 'loose' }),                                       // uncategorised
      txn({ categoryId: food.id, source: 'you', amountCents: -9999, date: '2031-04-01', description: 'next month' }),
    ]);
    const s = await store.summary('2031-03');
    const by = Object.fromEntries(s.categories.filter(c => c.name.startsWith('T-')).map(c => [c.name, c]));
    expect(by['T-Food']).toMatchObject({ budgetedCents: 10000, spentCents: 9000, remainingCents: 1000, state: 'near' });
    expect(by['T-Fun']).toMatchObject({ spentCents: 6000, remainingCents: -1000, state: 'over' });
    expect(by['T-Free']).toMatchObject({ budgetedCents: null, remainingCents: null, state: 'no_budget' });
    expect(s.totals.uncategorisedSpentCents).toBeGreaterThanOrEqual(300);
    expect(s.needsYou.guesses).toBeGreaterThanOrEqual(1);
    expect(s.needsYou.overBudget).toBeGreaterThanOrEqual(1);
  });

  it('marks an owner choice as "you" and clears it with null', async () => {
    const c = await store.createCategory({ name: 'T-Food' });
    await store.addTransactions([txn({ categoryId: c.id, source: 'agent_guess', confidence: 0.6 })]);
    const [t] = await store.listTransactions({ month: '2031-03', needsReview: true });
    expect(t).toMatchObject({ source: 'agent_guess', confidence: 0.6 });
    await store.categorise([t!.id], c.id);
    expect((await store.listTransactions({ month: '2031-03', needsReview: true }))).toHaveLength(0);
    await store.categorise([t!.id], null);
    expect((await store.listTransactions({ month: '2031-03', needsReview: true }))).toHaveLength(1);
    await expect(store.categorise([t!.id], '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('totals money out and in by month and compares only with periods the history covers', async () => {
    const row = (date: string, amountCents: number) => txn({ date, amountCents, description: `trend ${date}` });
    await store.addTransactions([
      row('2029-01-10', -1000), row('2029-02-05', -2000), row('2029-02-20', -3000), row('2029-02-28', 500),
      row('2029-03-01', -400), row('2029-03-15', -600), row('2029-03-20', -9999),
    ]);
    const t = await store.trend('2029-03-15');
    expect(t.firstDate).toBe('2029-01-10');
    expect(t.months).toEqual([
      { month: '2029-01', outCents: 1000, inCents: 0 },
      { month: '2029-02', outCents: 5000, inCents: 500 },
      { month: '2029-03', outCents: 1000, inCents: 0 },          // the 20th is after the date asked
    ]);
    expect(t.monthToDate).toEqual({ currentCents: 1000, previousCents: 2000 });   // 1-15 March against 1-15 February
    expect(t.lastMonth).toEqual({ currentCents: 5000, previousCents: null });     // history starts mid-January
    expect(t.yearToDate).toEqual({ currentCents: 7000, previousCents: null });
    expect((await store.trend('2029-03-31')).monthToDate).toEqual({ currentCents: 10999, previousCents: 5000 }); // held to 28 February
    expect((await store.trend('2028-06-01')).months).toEqual([]);
    await expect(store.trend('2029-02-30')).rejects.toBeInstanceOf(BudgetError);
    await expect(store.trend('soon')).rejects.toBeInstanceOf(BudgetError);
  });

  it('stores the rules only if they are valid YAML', async () => {
    expect(await store.getRules()).toEqual({ yaml: '', updatedAt: null });
    await store.putRules('rules:\n  - match: GROCER\n    category: Food\n');
    expect((await store.getRules()).yaml).toContain('GROCER');
    await expect(store.putRules('rules: [unclosed')).rejects.toBeInstanceOf(BudgetError);
    await expect(store.putRules(`rules: []\n# ${'x'.repeat(260 * 1024)}`)).rejects.toThrow('larger than 256 KB');
    await expect(store.putRules('rules:\n  - match: x\n')).rejects.toThrow('needs a "category"');
  });

  it('returns the whole budget: the first budgeted month through the last, the current month and any asked for', async () => {
    const rent = await store.createCategory({ name: 'T-Rent' });
    const gone = await store.createCategory({ name: 'T-Gone' });
    await store.setMonthAmount(rent.id, '2031-02', 100);
    await store.setMonthAmount(rent.id, '2033-05', 200);            // 28 months: past what a plain plan allows
    await store.setMonthAmount(gone.id, '2029-01', 1);
    await store.archiveCategory(gone.id);                           // a closed category does not stretch the span

    const all = await store.planAll('2031-04');
    expect([all.months[0], all.months.at(-1), all.months.length, all.truncated]).toEqual(['2031-02', '2033-05', 28, false]);
    const row = all.categories.find(c => c.categoryId === rent.id)!;
    expect([row.amounts[0]!.cents, row.amounts.at(-1)!.cents, row.amounts[1]!.cents]).toEqual([100, 200, null]);

    expect((await store.planAll('2031-04', '2033-08')).months.at(-1)).toBe('2033-08');
    expect((await store.planAll('2030-11')).months[0]).toBe('2030-11');
    expect((await store.planAll('2034-01')).months.at(-1)).toBe('2034-01');
    await expect(store.planAll('2031-13')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(store.planAll('2031-04', 'soon')).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('keeps the current month in sight when the budget is longer than ten years', async () => {
    const rent = await store.createCategory({ name: 'T-Rent' });
    await store.setMonthAmount(rent.id, '2001-01', 1);
    await store.setMonthAmount(rent.id, '2099-12', 2);
    const all = await store.planAll('2031-04');
    expect([all.months[0], all.months.at(-1), all.months.length, all.truncated]).toEqual(['2029-04', '2039-03', 120, true]);
  });

  it('sets one amount on several months at once, all or none', async () => {
    const rent = await store.createCategory({ name: 'T-Rent' });
    await store.setMonthAmount(rent.id, '2031-04', 1);
    await store.setMonthAmounts(rent.id, ['2031-04', '2031-05', '2031-06', '2031-06'], 90000);
    const cents = async () => (await store.plan('2031-03', 4)).categories.find(c => c.categoryId === rent.id)!.amounts.map(a => a.cents);
    expect(await cents()).toEqual([null, 90000, 90000, 90000]);

    await expect(store.setMonthAmounts(rent.id, ['2031-03', '2031-13'], 5)).rejects.toMatchObject({ kind: 'invalid' });
    await expect(store.setMonthAmounts(rent.id, [], 5)).rejects.toMatchObject({ kind: 'invalid' });
    await expect(store.setMonthAmounts(rent.id, ['2031-03'], -1)).rejects.toMatchObject({ kind: 'invalid' });
    expect(await cents()).toEqual([null, 90000, 90000, 90000]);

    await store.setMonthAmounts(rent.id, ['2031-04', '2031-05'], null);
    expect(await cents()).toEqual([null, null, null, 90000]);
    await store.archiveCategory(rent.id);
    await expect(store.setMonthAmounts(rent.id, ['2031-03'], 5)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('makes, renames and deletes labels, one name each whatever the case', async () => {
    const labels = new LabelStore(pool);
    const joint = await labels.create('  T-S   Joint ');
    expect(joint).toMatchObject({ name: 'T-S Joint', accounts: 0, categories: 0 });
    await expect(labels.create('t-s joint')).rejects.toMatchObject({ kind: 'conflict' });
    await expect(labels.create('   ')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(labels.create('x'.repeat(41))).rejects.toMatchObject({ kind: 'invalid' });
    const other = await labels.create('T-S Other');
    await expect(labels.rename(other.id, 'T-S JOINT')).rejects.toMatchObject({ kind: 'conflict' });
    expect(await labels.rename(other.id, 'T-S Mine')).toMatchObject({ id: other.id, name: 'T-S Mine' });
    expect((await labels.list()).filter(l => l.name.startsWith('T-S')).map(l => l.name)).toEqual(['T-S Joint', 'T-S Mine']);
    await labels.delete(other.id);
    await expect(labels.delete(other.id)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(labels.rename(other.id, 'T-S Gone')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('puts one label on a category, archived or not, carries it in the plan, and drops it with the label', async () => {
    const labels = new LabelStore(pool);
    const joint = await labels.create('T-S Joint');
    const mine = await labels.create('T-S Mine');
    const rent = await store.createCategory({ name: 'T-Rent' });
    const old = await store.createCategory({ name: 'T-Old' });
    await store.archiveCategory(old.id);
    expect(rent.labelId).toBeNull();

    await labels.setCategoryLabel(rent.id, joint.id);
    await labels.setCategoryLabel(rent.id, mine.id);                 // replaces: one at most
    await labels.setCategoryLabel(old.id, mine.id);                  // an archived category's past spending is still reported
    const stored = async () => new Map((await store.listCategories({ includeArchived: true })).map(c => [c.id, c.labelId]));
    expect([(await stored()).get(rent.id), (await stored()).get(old.id)]).toEqual([mine.id, mine.id]);
    expect((await store.plan('2031-03', 1)).categories.find(c => c.categoryId === rent.id)!.labelId).toBe(mine.id);
    expect((await store.updateCategory(rent.id, { name: 'T-Rent2' })).labelId).toBe(mine.id);
    expect((await labels.list()).find(l => l.id === mine.id)).toMatchObject({ categories: 2, accounts: 0 });

    await expect(labels.setCategoryLabel(rent.id, '11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(labels.setCategoryLabel(rent.id, 'joint')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(labels.setCategoryLabel(rent.id, undefined)).rejects.toMatchObject({ kind: 'invalid' });
    await expect(labels.setCategoryLabel('11111111-1111-4111-8111-111111111111', mine.id)).rejects.toMatchObject({ kind: 'not_found' });
    await labels.setCategoryLabel(old.id, null);
    expect((await stored()).get(old.id)).toBeNull();
    await labels.delete(mine.id);
    expect((await stored()).get(rent.id)).toBeNull();
  });

  // -- rules and approvals --------------------------------------------------------------------------------------
  // Payees start "Zzrule" so these rules cannot touch rows other test files make.

  const bought = (payee: string, over: Record<string, unknown> = {}) => txn({ payee, description: '', ...over });
  /** payee → [category name, source] */
  const sorted = async () => {
    const names = new Map((await store.listCategories({ includeArchived: true })).map(c => [c.id, c.name]));
    const rows = await store.listTransactions({ month: '2031-03', limit: 500 });
    return Object.fromEntries(rows.filter(r => r.payee.startsWith('Zzrule')).map(r => [`${r.payee}${r.amountCents > 0 ? ' +' : ''}`, [r.categoryId ? names.get(r.categoryId) : null, r.source]]));
  };
  const idOf = async (payee: string) => (await store.listTransactions({ month: '2031-03', limit: 500 })).find(r => r.payee === payee)!.id;

  it('categorises new transactions by the rules as they arrive', async () => {
    await store.createCategory({ name: 'T-Food' });
    await store.putRules('rules:\n  - match: { payee: zzrule grocer, direction: out }\n    category: t-food\n  - match: zzrule nowhere\n    category: T-Missing\n');
    await store.addTransactions([bought('Zzrule Grocer 0001'), bought('Zzrule Grocer 0002', { amountCents: 900 }), bought('Zzrule Nowhere'), bought('Zzrule Other')]);
    expect(await sorted()).toEqual({
      'Zzrule Grocer 0001': ['T-Food', 'rule'], 'Zzrule Grocer 0002 +': [null, null], 'Zzrule Nowhere': [null, null], 'Zzrule Other': [null, null],
    });
  });

  it('remembers an approved category for the merchant, and never changes one the owner chose', async () => {
    const food = await store.createCategory({ name: 'T-Food' });
    const fun = await store.createCategory({ name: 'T-Fun' });
    await store.addTransactions([bought('Zzrule Cafe 1001'), bought('Zzrule Cafe 1002'), bought('Zzrule Cafe 1003'), bought('Zzrule Cafe 1004', { amountCents: 500 })]);
    await store.categorise([await idOf('Zzrule Cafe 1003')], fun.id);

    expect(await store.approve([{ id: await idOf('Zzrule Cafe 1001'), categoryId: food.id, remember: true }])).toEqual({ updated: 1, alsoChanged: 1, notRemembered: 0 });
    expect(await sorted()).toEqual({
      'Zzrule Cafe 1001': ['T-Food', 'you'], 'Zzrule Cafe 1002': ['T-Food', 'rule'], 'Zzrule Cafe 1003': ['T-Fun', 'you'], 'Zzrule Cafe 1004 +': [null, null],
    });
    expect((await store.getRules()).yaml).toContain('payee: zzrule cafe');
    await store.addTransactions([bought('Zzrule Cafe 2001')]);
    expect((await sorted())['Zzrule Cafe 2001']).toEqual(['T-Food', 'rule']);

    // A newer choice replaces the rule, and what the old rule had categorised follows.
    await store.approve([{ id: await idOf('Zzrule Cafe 1002'), categoryId: fun.id, remember: true }]);
    expect(await sorted()).toMatchObject({ 'Zzrule Cafe 1001': ['T-Food', 'you'], 'Zzrule Cafe 2001': ['T-Fun', 'rule'] });
    expect(((await store.getRules()).yaml.match(/payee: zzrule cafe/g) ?? []).length).toBe(1);
  });

  it('approves without remembering when asked, and says when a choice cannot become a rule', async () => {
    const food = await store.createCategory({ name: 'T-Food' });
    await store.addTransactions([bought('Zzrule Once'), bought('Zzrule Once', { date: '2031-03-11' }), bought('', { description: '998877', amountCents: -1 })]);
    const rows = await store.listTransactions({ month: '2031-03', limit: 500 });
    const once = rows.find(r => r.payee === 'Zzrule Once')!;
    const number = rows.find(r => r.description === '998877')!;
    expect([once.remember, number.remember]).toEqual([true, false]);
    expect(await store.approve([{ id: once.id, categoryId: food.id, remember: false }, { id: number.id, categoryId: food.id, remember: true }]))
      .toEqual({ updated: 2, alsoChanged: 0, notRemembered: 1 });
    expect((await store.getRules()).yaml).toBe('');
  });

  it('approves all of a batch or none of it', async () => {
    const food = await store.createCategory({ name: 'T-Food' });
    const old = await store.createCategory({ name: 'T-Old' });
    await store.archiveCategory(old.id);
    await store.addTransactions([bought('Zzrule Batch')]);
    const id = await idOf('Zzrule Batch');
    for (const bad of [{ id, categoryId: old.id }, { id: '11111111-1111-4111-8111-111111111111', categoryId: food.id }]) {
      await expect(store.approve([{ id, categoryId: food.id, remember: true }, { ...bad, remember: true }])).rejects.toMatchObject({ kind: 'not_found' });
    }
    expect(await sorted()).toEqual({ 'Zzrule Batch': [null, null] });
    expect((await store.getRules()).yaml).toBe('');
    await expect(store.approve([])).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('keeps rule-made categories in line with edited rules, leaving those of an archived category', async () => {
    await store.createCategory({ name: 'T-Food' });
    await store.createCategory({ name: 'T-Fun' });
    await store.addTransactions([bought('Zzrule Shop'), bought('Zzrule Club')]);
    const rules = (shop: string) => `rules:\n  - match: { payee: zzrule shop }\n    category: ${shop}\n  - match: { payee: zzrule club }\n    category: T-Fun\n`;
    expect((await store.putRules(rules('T-Food'))).changed).toBe(2);                   // applied to what was already there
    expect((await store.putRules(rules('T-Fun'))).changed).toBe(1);
    expect((await sorted())['Zzrule Shop']).toEqual(['T-Fun', 'rule']);
    const fun = (await store.listCategories()).find(c => c.name === 'T-Fun')!;
    await store.archiveCategory(fun.id);
    expect((await store.putRules(rules('T-Fun'))).changed).toBe(0);
    expect((await sorted())['Zzrule Club']).toEqual(['T-Fun', 'rule']);
    expect((await store.putRules('rules: []\n')).changed).toBe(2);                     // deleted rules: back to uncategorised
    expect(await sorted()).toEqual({ 'Zzrule Shop': [null, null], 'Zzrule Club': [null, null] });
  });

  it('keeps rules following a category renamed by the owner or by an applied proposal', async () => {
    const food = await store.createCategory({ name: 'T-Food' });
    await store.putRules('rules:\n  - match: zzrule grocer\n    category: T-Food\n');
    await store.updateCategory(food.id, { name: 'T-Groceries' });
    expect((await store.getRules()).yaml).toContain('category: T-Groceries');

    const proposals = new ProposalStore(pool);
    const proposal = await proposals.propose('t-rules-conversation', [{ name: 'T-Provisions', renameFrom: 'T-Groceries' }]);
    await proposals.apply(proposal.id, 't-rules-conversation');
    expect((await store.getRules()).yaml).toContain('category: T-Provisions');
    await store.addTransactions([bought('Zzrule Grocer')]);
    expect((await sorted())['Zzrule Grocer']).toEqual(['T-Provisions', 'rule']);
    await pool.query(`DELETE FROM budget_proposals WHERE conversation_id = 't-rules-conversation'`);
  });

  // -- suggestions from a model ---------------------------------------------------------------------------------

  /**
   * A model that answers for payees starting "Zzai" with the category their name ends in, and null for anyone else's.
   * "unsure" lowers its confidence. `asked` records the payees it was sent.
   */
  const model = (over: { before?: () => Promise<void>; reply?: () => { ok: false; error: string } | { ok: true; text: string } } = {}) => {
    const asked: string[] = [];
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const extract = vi.fn(async (prompt: string) => {
      await over.before?.();
      if (over.reply) return over.reply();
      const items = prompt.split('\n').filter(l => l.startsWith('{"n":')).map(l => JSON.parse(l) as { n: number; payee: string });
      asked.push(...items.map(i => i.payee).filter(p => p.startsWith('Zzai')));
      const answers = items.map(i => {
        const wanted = /^Zzai .*?-> (T-\w+)/.exec(i.payee)?.[1];
        return { n: i.n, category: wanted ?? null, confidence: i.payee.includes('unsure') ? 0.3 : 0.9 };
      });
      return { ok: true as const, text: `Here you go: ${JSON.stringify(answers)}` };
    });
    return { categoriser: new BudgetCategoriser({ pool, llm: { extract }, logger: logger as unknown as Logger }), extract, asked, logger };
  };
  const guessed = async () => {
    const names = new Map((await store.listCategories()).map(c => [c.id, c.name]));
    const rows = await store.listTransactions({ month: '2031-03', limit: 500 });
    return Object.fromEntries(rows.filter(r => r.payee.startsWith('Zzai')).map(r => [`${r.payee} ${r.amountCents}`, [r.categoryId ? names.get(r.categoryId) : null, r.source, r.confidence]]));
  };

  it('marks the model\'s sure, fitting answers as guesses, asking once per merchant', async () => {
    await store.createCategory({ name: 'T-Food' });
    await store.createCategory({ name: 'T-Pay', kind: 'income' });
    await store.addTransactions([
      bought('Zzai Grocer -> T-Food', { amountCents: -100 }), bought('Zzai Grocer -> T-Food', { amountCents: -200 }),
      bought('Zzai unsure -> T-Food', { amountCents: -300 }), bought('Zzai Missing -> T-Nothing', { amountCents: -400 }),
      bought('Zzai Wrong way -> T-Pay', { amountCents: -500 }), bought('Zzai Salary -> T-Pay', { amountCents: 600 }),
    ]);
    const { categoriser, asked } = model();
    const result = await categoriser.suggest(1000);
    expect(result.failed).toBe(false);
    expect(asked.filter(p => p.startsWith('Zzai Grocer'))).toHaveLength(1);
    expect(await guessed()).toEqual({
      'Zzai Grocer -> T-Food -100': ['T-Food', 'agent_guess', 0.9], 'Zzai Grocer -> T-Food -200': ['T-Food', 'agent_guess', 0.9],
      'Zzai unsure -> T-Food -300': [null, null, null], 'Zzai Missing -> T-Nothing -400': [null, null, null],
      'Zzai Wrong way -> T-Pay -500': [null, null, null], 'Zzai Salary -> T-Pay 600': ['T-Pay', 'agent_guess', 0.9],
    });
    expect((await store.summary('2031-03')).needsYou.guesses).toBeGreaterThanOrEqual(3);
  });

  it('asks about an unanswered one again only when the owner asks', async () => {
    await store.createCategory({ name: 'T-Food' });
    await store.addTransactions([bought('Zzai Missing -> T-Nothing')]);
    const { categoriser, asked, logger } = model();
    await categoriser.suggest(1000);
    expect(asked).toHaveLength(1);
    categoriser.request();                                        // as after a bank sync
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalledTimes(2));
    expect(asked).toHaveLength(1);
    await categoriser.suggest(1000);                              // the button
    expect(asked).toHaveLength(2);
  });

  it('runs the rules first, so the model is not asked about what they cover', async () => {
    await store.createCategory({ name: 'T-Food' });
    await store.addTransactions([bought('Zzai Ruled -> T-Food')]);
    await pool.query(`INSERT INTO budget_rules (id, yaml) VALUES (1, $1)`, ['rules:\n  - match: zzai ruled\n    category: T-Food\n']);
    const { categoriser, asked } = model();
    await categoriser.suggest(1000);
    expect(asked).toEqual([]);
    expect((await guessed())['Zzai Ruled -> T-Food -2500']).toEqual(['T-Food', 'rule', null]);
  });

  it('never overrides a choice made while the model was thinking', async () => {
    await store.createCategory({ name: 'T-Food' });
    const fun = await store.createCategory({ name: 'T-Fun' });
    await store.addTransactions([bought('Zzai Race -> T-Food')]);
    const { categoriser } = model({ before: async () => { await store.categorise([await idOf('Zzai Race -> T-Food')], fun.id); } });
    await categoriser.suggest(1000);
    expect((await guessed())['Zzai Race -> T-Food -2500']).toEqual(['T-Fun', 'you', null]);
  });

  it('reports a failed or unreadable answer and leaves those to be asked again', async () => {
    await store.createCategory({ name: 'T-Food' });
    await store.addTransactions([bought('Zzai Later -> T-Food')]);
    for (const reply of [() => ({ ok: false as const, error: 'overloaded' }), () => ({ ok: true as const, text: 'I cannot help with that.' })]) {
      const result = await model({ reply }).categoriser.suggest(1000);
      expect(result.failed).toBe(true);
      expect(result.remaining).toBeGreaterThanOrEqual(1);
    }
    const { rows } = await pool.query<{ asked: boolean }>(`SELECT ai_asked_at IS NOT NULL AS asked FROM budget_transactions WHERE payee = 'Zzai Later -> T-Food'`);
    expect(rows).toEqual([{ asked: false }]);
  });

  // -- rules proposed by the assistant --------------------------------------------------------------------------
  // Payees start "Zzprop"; every reading is narrowed to them.

  const assistant = () => new RuleProposalStore(pool);
  const shop = async () => {
    const food = await store.createCategory({ name: 'T-Food' });
    const fun = await store.createCategory({ name: 'T-Fun' });
    await store.addTransactions([
      bought('Zzprop Grocer 1001', { amountCents: -1000 }), bought('Zzprop Grocer 1002', { amountCents: -2000 }),
      bought('Zzprop Cinema', { amountCents: -1500 }), bought('Zzprop Cinema', { amountCents: -1600, date: '2031-03-11' }),
      bought('Zzprop e-Transfer', { amountCents: -5000 }),
    ]);
    await store.categorise([(await store.listTransactions({ month: '2031-03', limit: 500 })).find(r => r.amountCents === -1500)!.id], fun.id);
    return { food, fun };
  };
  const rulePlan = [{ payee: 'Zzprop Grocer', direction: 'out', category: 't-food' }, { contains: 'zzprop cinema', category: 'T-Fun' }];

  it('reads the merchants no rule covers, with what the owner chose for them', async () => {
    await shop();
    const read = await assistant().read({ search: 'zzprop' });
    expect(read.merchants.map(m => [m.payee, m.direction, m.transactions, m.total, m.ownerChose, m.generic])).toEqual([
      ['zzprop cinema', 'out', 2, -31, 'T-Fun', false], ['zzprop grocer', 'out', 2, -30, null, false], ['zzprop e-transfer', 'out', 1, -50, null, true],
    ]);
    expect(read.more).toBe(0);
    expect(read.categories).toContainEqual({ name: 'T-Food', type: 'expense' });
    await store.putRules('rules:\n  - match: zzprop grocer\n    category: T-Food\n');
    expect((await assistant().read({ search: 'zzprop', offset: 1 })).merchants.map(m => m.payee)).toEqual(['zzprop e-transfer']);
    await pool.query(`UPDATE budget_rules SET yaml = 'rules: nonsense'`);
    expect(await assistant().read({ search: 'zzprop' })).toMatchObject({ problem: '"rules" must be a list', rules: [] });
  });

  it('proposes changes without making them, saying what each would affect, then applies them all', async () => {
    await shop();
    const proposal = await assistant().propose('t-rulep-1', rulePlan);
    expect(proposal.changes).toEqual([
      { action: 'add', match: { payee: 'zzprop grocer', direction: 'out' }, category: 'T-Food', was: null, affects: 2 },
      // The one the owner chose is not counted: a rule never changes it.
      { action: 'add', match: { contains: 'zzprop cinema' }, category: 'T-Fun', was: null, affects: 1 },
    ]);
    expect((await store.getRules()).yaml).toBe('');
    expect((await assistant().pending('t-rulep-1'))!.id).toBe(proposal.id);
    expect(await assistant().pending('t-rulep-other')).toBeNull();
    await expect(assistant().apply(proposal.id, 't-rulep-other')).rejects.toMatchObject({ kind: 'conflict' });

    expect(await assistant().apply(proposal.id, 't-rulep-1')).toEqual({ rules: 2, changed: 3 });
    expect((await assistant().read({ search: 'zzprop' })).merchants.map(m => m.payee)).toEqual(['zzprop e-transfer']);
    await expect(assistant().apply(proposal.id, 't-rulep-1')).rejects.toMatchObject({ kind: 'conflict' });

    const next = await assistant().propose('t-rulep-1', [{ payee: 'zzprop grocer', direction: 'out', category: 'T-Fun' }, { contains: 'zzprop cinema', remove: true }, { contains: 'zzprop cinema', direction: 'in', category: 'T-Fun' }]);
    expect(next.changes.map(c => [c.action, c.category, c.was, c.affects])).toEqual([['change', 'T-Fun', 'T-Food', 2], ['remove', null, 'T-Fun', 1], ['add', 'T-Fun', null, 0]]);
    expect(await assistant().apply(next.id, 't-rulep-1')).toEqual({ rules: 3, changed: 3 });
  });

  it('refuses a proposal that names nothing real or says nothing new', async () => {
    await shop();
    await store.putRules('rules:\n  - match: { payee: zzprop grocer }\n    category: T-Food\n');
    const refused: Array<[unknown, RegExp]> = [
      [[], /at least one/], ['rules', /at least one/], [[{ category: 'T-Food' }], /either "payee" or "contains"/],
      [[{ contains: 'ab', category: 'T-Food' }], /three characters/], [[{ payee: 'x y', direction: 'up', category: 'T-Food' }], /"in" or "out"/],
      [[{ payee: 'x y' }], /needs a category/], [[{ payee: 'x y', category: 'T-Missing' }], /no open category/],
      [[{ payee: 'x y', remove: true }], /no rule for/], [[{ payee: 'zzprop grocer', category: 't-food' }], /already say this/],
      [[{ payee: 'x y', category: 'T-Food' }, { payee: 'X Y 123', category: 'T-Fun' }], /appears twice/],
    ];
    for (const [rules, why] of refused) await expect(assistant().propose('t-rulep-2', rules), JSON.stringify(rules)).rejects.toThrow(why);
    expect(await assistant().pending('t-rulep-2')).toBeNull();
  });

  it('applies nothing when a rule or its category has changed since, and keeps one proposal per chat', async () => {
    const { fun } = await shop();
    const first = await assistant().propose('t-rulep-3', rulePlan);
    const second = await assistant().propose('t-rulep-3', rulePlan);
    await expect(assistant().apply(first.id, 't-rulep-3')).rejects.toMatchObject({ kind: 'conflict' });
    await store.putRules('rules:\n  - match: { payee: zzprop grocer, direction: out }\n    category: T-Fun\n');
    await expect(assistant().apply(second.id, 't-rulep-3')).rejects.toThrow('changed since this was proposed');
    expect((await store.getRules()).yaml).not.toContain('zzprop cinema');

    await store.putRules('');
    const third = await assistant().propose('t-rulep-3', rulePlan);
    await store.archiveCategory(fun.id);
    await expect(assistant().apply(third.id, 't-rulep-3')).rejects.toMatchObject({ kind: 'conflict' });
    expect((await store.getRules()).yaml).toBe('');
    await assistant().discard(third.id, 't-rulep-3');
    await expect(assistant().discard(third.id, 't-rulep-3')).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('filters transactions by account or category label before the limit, and totals every match', async () => {
    const labels = new LabelStore(pool);
    const joint = await labels.create('T-S Joint');
    const rent = await store.createCategory({ name: 'T-Rent' });
    const loose = await store.createCategory({ name: 'T-Loose' });
    await labels.setCategoryLabel(rent.id, joint.id);
    await store.addTransactions([
      ...Array.from({ length: 60 }, (_, i) => bought(`Zzlabel ${i}`, { account: 'T-S shared', description: `n${i}`, amountCents: -100 })),
      bought('Zzlabel in', { account: 'T-S shared', amountCents: 700 }),
      bought('Zzlabel own', { account: 'T-S own', amountCents: -5, categoryId: rent.id }),
      bought('Zzlabel loose', { account: 'T-S own', amountCents: -3, categoryId: loose.id }),
    ]);
    await labels.setAccountLabel('T-S shared', joint.id);

    const byAccount = { month: '2031-03', accountLabelIds: [joint.id] };
    expect(await store.listTransactions({ ...byAccount, limit: 50 })).toHaveLength(50);
    const totals = await store.totalTransactions({ ...byAccount, limit: 50 }, 'account');
    expect(totals).toMatchObject({ count: 61, outCents: 6000, inCents: 700 });
    expect(totals.unlabelled).toBeGreaterThanOrEqual(2);

    const byCategory = { month: '2031-03', categoryLabelIds: [joint.id] };
    expect((await store.listTransactions(byCategory)).map(t => t.payee)).toEqual(['Zzlabel own']);
    expect((await store.totalTransactions(byCategory, 'category')).count).toBe(1);
    expect((await store.listTransactions({ month: '2031-03', accountLabelIds: ['11111111-1111-4111-8111-111111111111'] }))).toEqual([]);
    expect((await store.summary('2031-03')).categories.find(c => c.categoryId === rent.id)!.labelId).toBe(joint.id);

    // Imported accounts have no balance row, so a labelled one is counted as such.
    expect(await new AccountStore(pool).withoutBalance([joint.id])).toBe(1);
  });
});

