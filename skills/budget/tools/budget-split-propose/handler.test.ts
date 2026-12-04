import { describe, it, expect, vi } from 'vitest';
import { BudgetSplitProposeHandler } from './handler.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const splits = [{ transactionId: '11111111-1111-4111-8111-111111111111', parts: [{ category: 'Groceries', amount: 60 }, { category: 'Household', amount: 30 }] }];
const run = async (over: Partial<ToolContext>, propose = vi.fn().mockResolvedValue({ id: 'p', changes: splits })) => {
  const ctx = { input: { splits, conversationId: 'chat-9' }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), budgetSplitter: { propose }, ...over } as unknown as ToolContext;
  return { result: await new BudgetSplitProposeHandler().execute(ctx), propose };
};

describe('budget-split-propose', () => {
  it('fails closed without the budgetSplitter capability', async () => {
    expect((await run({ budgetSplitter: undefined })).result).toEqual({ success: false, error: expect.stringContaining('budgetSplitter') });
  });
  it('proposes into the chat the delegation came from, never one named in the input, and says nothing is split', async () => {
    const { result, propose } = await run({});
    expect(propose).toHaveBeenCalledWith('chat-1', splits);
    expect(result).toMatchObject({ success: true, data: { proposed: true, status: expect.stringContaining('NOTHING HAS BEEN SPLIT YET'), transactions: 1 } });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('signal') }, { taskMetadata: origin('email') }, { taskMetadata: undefined }, { channelId: 'scheduler' }, { channelId: 'web' }]) {
      const { result, propose } = await run(over);
      expect(result.success).toBe(false);
      expect(propose).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    expect((await run({}, vi.fn().mockRejectedValue(new BudgetError('A split needs between 2 and 20 parts')))).result).toEqual({ success: false, error: 'A split needs between 2 and 20 parts' });
    expect(JSON.stringify((await run({}, vi.fn().mockRejectedValue(new Error('password=hunter2')))).result)).not.toContain('hunter2');
  });
});
