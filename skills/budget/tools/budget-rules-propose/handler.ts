// skills/budget/tools/budget-rules-propose/handler.ts
//
// Puts proposed rule changes in front of the owner, in the web chat they asked from (ADR-074). It writes a proposal and
// nothing else: only the owner's console can apply one. The chat is taken from the delegation record that only
// `delegate` writes, never from the model's input.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';

export const AWAITING = 'NOTHING HAS CHANGED YET. A card in the chat shows these rules. They are saved only if the owner replies "yes" or presses Apply there.';

export class BudgetRulesProposeHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.budgetRuleAssistant;
    if (!assistant) return { success: false, error: 'budget-rules-propose requires budgetRuleAssistant capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'Rule changes can only be proposed when the owner asks from the web chat' };
    }
    try {
      const proposal = await assistant.propose(conversationId, ctx.input['rules']);
      const count = (action: string) => proposal.changes.filter(c => c.action === action).length;
      return {
        success: true,
        data: {
          proposed: true, status: AWAITING, toAdd: count('add'), toChange: count('change'), toRemove: count('remove'),
          transactionsAffected: proposal.changes.reduce((n, c) => n + c.affects, 0),
        },
      };
    } catch (err) {
      if (err instanceof BudgetError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'budget-rules-propose failed');
      return { success: false, error: 'The proposal could not be saved just now' };
    }
  }
}
