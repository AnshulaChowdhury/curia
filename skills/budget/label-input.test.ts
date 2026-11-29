// The label inputs of the budget tools: passed to the reader when well formed, refused otherwise, and the reader's
// refusal of an unknown label reaches the specialist so it can ask.
import { describe, it, expect, vi } from 'vitest';
import { readLabels } from './label-input.js';
import { BudgetSummaryHandler } from './tools/budget-summary/handler.js';
import { BudgetPlanHandler } from './tools/budget-plan/handler.js';
import { BudgetNetWorthHandler } from './tools/budget-net-worth/handler.js';
import { BudgetNeedsReviewHandler } from './tools/budget-needs-review/handler.js';
import { BudgetTransactionsHandler } from './tools/budget-transactions/handler.js';
import { BudgetError } from '../../src/budget/budget-store.js';
import type { ToolContext, ToolHandler } from '../../src/skills/types.js';
import { createSilentLogger } from '../../src/logger.js';

const tools: Array<[string, ToolHandler]> = [
  ['summary', new BudgetSummaryHandler()], ['plan', new BudgetPlanHandler()], ['netWorth', new BudgetNetWorthHandler()],
  ['needsReview', new BudgetNeedsReviewHandler()], ['transactions', new BudgetTransactionsHandler()],
];
const run = async (handler: ToolHandler, input: Record<string, unknown>, read = vi.fn().mockResolvedValue({})) => {
  const reader = { summary: read, plan: read, netWorth: read, needsReview: read, transactions: read };
  const ctx = { input: { month: '2031-03', from: '2031-03', ...input }, log: createSilentLogger(), timezone: 'UTC', budgetReader: reader } as unknown as ToolContext;
  return { result: await handler.execute(ctx), read };
};

describe('budget tools and labels', () => {
  it('accepts a list of names, or nothing', () => {
    expect(readLabels(undefined)).toEqual({ ok: true });
    expect(readLabels(['Joint'])).toEqual({ ok: true, labels: ['Joint'] });
    for (const bad of ['Joint', [1], null, {}]) expect(readLabels(bad).ok).toBe(false);
  });
  it.each(tools)('%s passes labels to the reader', async (_name, handler) => {
    const { result, read } = await run(handler, { labels: ['Joint'] });
    expect(result.success).toBe(true);
    expect(JSON.stringify(read.mock.calls[0])).toContain('["Joint"]');
  });
  it.each(tools)('%s refuses a malformed label rather than answering for everything', async (_name, handler) => {
    const { result, read } = await run(handler, { labels: 'Joint' });
    expect(result).toEqual({ success: false, error: 'labels must be a list of label names' });
    expect(read).not.toHaveBeenCalled();
  });
  it.each(tools)('%s passes on the reader\'s refusal of an unknown label', async (_name, handler) => {
    const { result } = await run(handler, { labels: ['Nobody'] }, vi.fn().mockRejectedValue(new BudgetError('There is no label called "Nobody".', 'not_found')));
    expect(result).toEqual({ success: false, error: 'There is no label called "Nobody".' });
  });
  it('refuses a labelBy that is neither account nor category', async () => {
    for (const handler of [new BudgetNeedsReviewHandler(), new BudgetTransactionsHandler()]) {
      const { result, read } = await run(handler, { labels: ['Joint'], labelBy: 'person' });
      expect(result.success).toBe(false);
      expect(read).not.toHaveBeenCalled();
    }
  });
});
