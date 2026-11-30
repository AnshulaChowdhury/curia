import { describe, it, expect, vi } from 'vitest';
import { BudgetCommentProposeHandler } from './handler.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const comments = [{ category: 'Groceries', month: '2026-11', text: 'Holiday hosting' }];
const run = async (over: Partial<ToolContext>, propose = vi.fn().mockResolvedValue({ id: 'p', changes: comments })) => {
  const ctx = { input: { comments, conversationId: 'chat-9' }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), budgetCommenter: { propose }, ...over } as unknown as ToolContext;
  return { result: await new BudgetCommentProposeHandler().execute(ctx), propose };
};

describe('budget-comment-propose', () => {
  it('fails closed without the budgetCommenter capability', async () => {
    expect((await run({ budgetCommenter: undefined })).result).toEqual({ success: false, error: expect.stringContaining('budgetCommenter') });
  });
  it('proposes into the chat the delegation came from, and says nothing has been added', async () => {
    const { result, propose } = await run({});
    expect(propose).toHaveBeenCalledWith('chat-1', comments);
    expect(result).toMatchObject({ success: true, data: { proposed: true, status: expect.stringContaining('NOTHING HAS BEEN ADDED YET'), comments: 1 } });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('signal') }, { taskMetadata: origin('email') }, { taskMetadata: undefined }, { channelId: 'scheduler' }, { channelId: 'web' }]) {
      const { result, propose } = await run(over);
      expect(result.success).toBe(false);
      expect(propose).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    expect((await run({}, vi.fn().mockRejectedValue(new BudgetError('Give at least one comment')))).result).toEqual({ success: false, error: 'Give at least one comment' });
    expect(JSON.stringify((await run({}, vi.fn().mockRejectedValue(new Error('password=hunter2')))).result)).not.toContain('hunter2');
  });
});
