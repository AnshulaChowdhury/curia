// Budget comments against real Postgres: where they sit, what follows a category, and that a proposal adds nothing until
// the owner applies it. Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { BudgetStore } from '../../src/budget/budget-store.js';
import { CommentStore, MAX_COMMENTS_PER_PLACE, MAX_COMMENT_LENGTH } from '../../src/budget/comment-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const CHAT = 'comment-test-chat';

describeIf('budget comments', () => {
  let pool: pg.Pool;
  let budget: BudgetStore;
  let comments: CommentStore;

  const wipe = async () => {
    // A category's comments go with it; comments on a month alone are marked by their text.
    await pool.query(`DELETE FROM budget_categories WHERE lower(name) LIKE 'n-%'`);
    await pool.query(`DELETE FROM budget_comments WHERE body LIKE 'n-%'`);
    await pool.query(`DELETE FROM budget_comment_proposals WHERE conversation_id LIKE 'comment-test-%'`);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    budget = new BudgetStore(pool);
    comments = new CommentStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  const mine = async () => (await comments.list()).filter(c => c.text.startsWith('n-'));

  it('keeps a comment on a category, a month, or one amount, and deletes one', async () => {
    const food = await budget.createCategory({ name: 'N-Food' });
    await comments.add({ categoryId: food.id, text: 'n-category' });
    await comments.add({ month: '2031-03', text: 'n-month' });
    const cell = await comments.add({ categoryId: food.id, month: '2031-03', text: '  n-amount\r\nsecond line  ' });
    expect(cell).toMatchObject({ category: 'N-Food', month: '2031-03', text: 'n-amount\nsecond line', author: 'owner' });
    expect((await mine()).map(c => [c.category, c.month])).toEqual([['N-Food', null], [null, '2031-03'], ['N-Food', '2031-03']]);
    await comments.remove(cell.id);
    expect(await mine()).toHaveLength(2);
    await expect(comments.remove(cell.id)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('refuses a comment with nowhere to sit, no words, too many words or an unknown category, and removes secrets', async () => {
    await expect(comments.add({ text: 'n-x' })).rejects.toThrow('Choose a category, a month, or both');
    await expect(comments.add({ month: '2031-13', text: 'n-x' })).rejects.toThrow('YYYY-MM');
    await expect(comments.add({ month: '2031-03', text: '   ' })).rejects.toThrow('Write the comment');
    await expect(comments.add({ month: '2031-03', text: 'n'.repeat(MAX_COMMENT_LENGTH + 1) })).rejects.toThrow('500 characters');
    await expect(comments.add({ categoryId: 'nope', text: 'n-x' })).rejects.toThrow('not a category id');
    await expect(comments.add({ categoryId: '11111111-1111-4111-8111-111111111111', text: 'n-x' })).rejects.toMatchObject({ kind: 'not_found' });
    // 500 characters that are two UTF-16 units each still fit.
    await comments.add({ month: '2031-03', text: `n-${'😀'.repeat(MAX_COMMENT_LENGTH - 2)}` });
    const secret = await comments.add({ month: '2031-03', text: 'n-bank password: Sup3r-Secret!9' });
    expect(secret.text).toContain('[secret removed]');
    expect(JSON.stringify(await mine())).not.toContain('Sup3r');
  });

  it('limits the comments in one place', async () => {
    for (let i = 0; i < MAX_COMMENTS_PER_PLACE; i += 1) await comments.add({ month: '2031-05', text: `n-${i}` });
    await expect(comments.add({ month: '2031-05', text: 'n-more' })).rejects.toMatchObject({ kind: 'conflict' });
    await comments.add({ month: '2031-06', text: 'n-elsewhere' });
  });

  it('follows a rename, hides an archived category, and goes with a deleted one', async () => {
    const food = await budget.createCategory({ name: 'N-Food' });
    const gone = await budget.createCategory({ name: 'N-Gone' });
    await comments.add({ categoryId: food.id, text: 'n-food' });
    await comments.add({ categoryId: gone.id, text: 'n-gone' });
    await budget.updateCategory(food.id, { name: 'N-Groceries' });
    await budget.deleteCategory(gone.id);
    expect((await mine()).map(c => c.category)).toEqual(['N-Groceries']);
    await budget.archiveCategory(food.id);
    expect(await mine()).toEqual([]);
    await expect(comments.add({ categoryId: food.id, text: 'n-late' })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('shows the months that have comments in the whole budget', async () => {
    await comments.add({ month: '2031-01', text: 'n-early' });
    await comments.add({ month: '2031-06', text: 'n-late' });
    const plan = await budget.planAll('2031-03');
    expect(plan.months[0]! <= '2031-01').toBe(true);
    expect(plan.months[plan.months.length - 1]! >= '2031-06').toBe(true);
  });

  it('adds nothing until applied, then adds every comment as the assistant', async () => {
    const food = await budget.createCategory({ name: 'N-Food' });
    await comments.add({ categoryId: food.id, text: 'n-already' });
    const made = await comments.propose(CHAT, [
      { category: 'n-food', month: '2031-03', text: 'n-hosting' },
      { month: '2031-04', text: 'n-tax month' },
      { category: 'N-Food', text: 'n-already' },
      { month: '2031-04', text: 'n-tax month' },
    ]);
    // What is there already, or asked for twice, is not proposed.
    expect(made.changes).toEqual([
      { categoryId: food.id, category: 'N-Food', month: '2031-03', text: 'n-hosting' },
      { categoryId: null, category: null, month: '2031-04', text: 'n-tax month' },
    ]);
    expect(await mine()).toHaveLength(1);
    expect(await comments.pending(CHAT)).toMatchObject({ id: made.id });
    expect(await comments.pending('comment-test-other')).toBeNull();
    await expect(comments.apply(made.id, 'comment-test-other')).rejects.toMatchObject({ kind: 'conflict' });

    expect(await comments.apply(made.id, CHAT)).toEqual({ added: 2 });
    expect((await mine()).map(c => c.author)).toEqual(['owner', 'assistant', 'assistant']);
    await expect(comments.apply(made.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('adds nothing when a category changed since, replaces a waiting proposal, and can discard', async () => {
    const food = await budget.createCategory({ name: 'N-Food' });
    const first = await comments.propose(CHAT, [{ month: '2031-03', text: 'n-first' }]);
    const second = await comments.propose(CHAT, [{ month: '2031-03', text: 'n-month' }, { category: 'N-Food', text: 'n-food' }]);
    await expect(comments.apply(first.id, CHAT)).rejects.toMatchObject({ kind: 'conflict' });
    await budget.updateCategory(food.id, { name: 'N-Renamed' });
    await expect(comments.apply(second.id, CHAT)).rejects.toThrow('"N-Food" has changed');
    expect(await mine()).toEqual([]);
    await comments.discard(second.id, CHAT);
    expect(await comments.pending(CHAT)).toBeNull();
    await expect(comments.propose(CHAT, [{ category: 'N-Nobody', text: 'n-x' }])).rejects.toThrow('no open category');
    await expect(comments.propose(CHAT, [{ text: 'n-x' }])).rejects.toThrow('a category, a month, or both');
    await expect(comments.propose(CHAT, [])).rejects.toThrow('at least one');
  });
});
