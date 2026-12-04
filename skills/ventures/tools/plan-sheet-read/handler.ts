// skills/ventures/tools/plan-sheet-read/handler.ts
//
// The spreadsheet the owner attached to the web chat the request came from (usually a pro forma), for the Project
// Manager (ADR-096). The same read as budget-sheet-read, which is the budget agent's alone. Read-only. The chat is taken
// from the delegation record that only `delegate` writes, never from the model's input.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';

export class PlanSheetReadHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'plan-sheet-read requires venturesAssistant capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'A spreadsheet can only be read when the owner asks from the web chat it is attached to' };
    }
    const from = typeof ctx.input['from'] === 'number' ? ctx.input['from'] : undefined;
    try {
      const sheet = await assistant.readSheet(conversationId, from);
      if (!sheet) return { success: true, data: { attached: false } };
      // When it was last saved says nothing about the plan; leave it out rather than send a raw UTC time.
      const { savedAt: _savedAt, ...rest } = sheet;
      return { success: true, data: { attached: true, ...rest } };
    } catch (err) {
      if (err instanceof BudgetError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'plan-sheet-read failed');
      return { success: false, error: 'The spreadsheet could not be read just now' };
    }
  }
}
