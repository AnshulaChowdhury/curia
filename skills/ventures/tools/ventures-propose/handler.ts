// skills/ventures/tools/ventures-propose/handler.ts
//
// Puts proposed additions to a business's plan in front of the owner, in the web chat they asked from (ADR-096). It
// writes a proposal and nothing else: only the owner's console can apply one. The chat is taken from the delegation
// record that only `delegate` writes, never from the model's input.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';

export const AWAITING = 'NOTHING HAS BEEN CHANGED YET. A card in the chat shows these changes. They are made only if the owner replies "yes" or presses Apply there.';
export const QUESTIONS = 'The files disagree on some values: the card shows each choice with nothing picked, and it cannot be applied until the owner chooses. Ask those questions FIRST in your reply, with both values and their sources, and do not say which you think is right.';

export class VenturesProposeHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-propose requires venturesAssistant capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'Changes to a plan can only be proposed when the owner asks from the web chat' };
    }
    try {
      const done = await assistant.propose(conversationId, String(ctx.input['businessId'] ?? ''), ctx.input['summary'], ctx.input['changes'], ctx.input['sourceFileIds']);
      return {
        success: true,
        data: {
          proposed: true, status: AWAITING, business: done.business, changes: done.changes, openChoices: done.openChoices,
          ...(done.openChoices > 0 ? { questions: QUESTIONS } : {}),
        },
      };
    } catch (err) {
      if (err instanceof VentureError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'ventures-propose failed');
      return { success: false, error: 'The proposal could not be saved just now' };
    }
  }
}
