// skills/budget/tools/budget-split-propose/handler.ts
//
// Puts proposed splits of transactions across categories in front of the owner, in the web chat they asked from
// (ADR-095). It writes a proposal and nothing else: only the owner's console can apply one. The chat is taken from the
// delegation record that only `delegate` writes, never from the model's input.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';

export const AWAITING = 'NOTHING HAS BEEN SPLIT YET. A card in the chat shows these splits. They are made only if the owner replies "yes" or presses Apply there.';

export class BudgetSplitProposeHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const splitter = ctx.budgetSplitter;
    if (!splitter) return { success: false, error: 'budget-split-propose requires budgetSplitter capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'Splits can only be proposed when the owner asks from the web chat' };
    }
    try {
      const proposal = await splitter.propose(conversationId, ctx.input['splits']);
      return { success: true, data: { proposed: true, status: AWAITING, transactions: proposal.changes.length } };
    } catch (err) {
      if (err instanceof BudgetError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'budget-split-propose failed');
      return { success: false, error: 'The proposal could not be saved just now' };
    }
  }
}
