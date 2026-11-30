// skills/budget/tools/budget-comment-propose/handler.ts
//
// Puts proposed budget comments in front of the owner, in the web chat they asked from (ADR-078). It writes a proposal
// and nothing else: only the owner's console can apply one. The chat is taken from the delegation record that only
// `delegate` writes, never from the model's input.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';

export const AWAITING = 'NOTHING HAS BEEN ADDED YET. A card in the chat shows these comments. They are saved only if the owner replies "yes" or presses Apply there.';

export class BudgetCommentProposeHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const commenter = ctx.budgetCommenter;
    if (!commenter) return { success: false, error: 'budget-comment-propose requires budgetCommenter capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'Budget comments can only be proposed when the owner asks from the web chat' };
    }
    try {
      const proposal = await commenter.propose(conversationId, ctx.input['comments']);
      return { success: true, data: { proposed: true, status: AWAITING, comments: proposal.changes.length } };
    } catch (err) {
      if (err instanceof BudgetError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'budget-comment-propose failed');
      return { success: false, error: 'The proposal could not be saved just now' };
    }
  }
}
