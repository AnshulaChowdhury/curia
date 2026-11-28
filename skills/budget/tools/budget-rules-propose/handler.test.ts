import { describe, it, expect, vi } from 'vitest';
import { BudgetRulesProposeHandler } from './handler.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const proposal = { id: 'p', changes: [{ action: 'add', affects: 3 }, { action: 'add', affects: 1 }, { action: 'remove', affects: 2 }] };
const run = async (over: Partial<ToolContext>, propose = vi.fn().mockResolvedValue(proposal)) => {
  const ctx = { input: { rules: [{ payee: 'x' }], conversationId: 'chat-9' }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), budgetRuleAssistant: { propose }, ...over } as unknown as ToolContext;
  return { result: await new BudgetRulesProposeHandler().execute(ctx), propose };
};

describe('budget-rules-propose', () => {
  it('fails closed without the budgetRuleAssistant capability', async () => {
    expect((await run({ budgetRuleAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('budgetRuleAssistant') });
  });
  it('proposes into the chat the delegation came from, and says nothing has changed', async () => {
    const { result, propose } = await run({});
    expect(propose).toHaveBeenCalledWith('chat-1', [{ payee: 'x' }]);
    expect(result).toMatchObject({ success: true, data: { proposed: true, status: expect.stringContaining('NOTHING HAS CHANGED YET'), toAdd: 2, toChange: 0, toRemove: 1, transactionsAffected: 6 } });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('signal') }, { taskMetadata: origin('email') }, { taskMetadata: undefined }, { channelId: 'scheduler' }, { channelId: 'web' }]) {
      const { result, propose } = await run(over);
      expect(result.success).toBe(false);
      expect(propose).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    expect((await run({}, vi.fn().mockRejectedValue(new BudgetError('Give at least one rule')))).result).toEqual({ success: false, error: 'Give at least one rule' });
    expect(JSON.stringify((await run({}, vi.fn().mockRejectedValue(new Error('password=hunter2')))).result)).not.toContain('hunter2');
  });
});
