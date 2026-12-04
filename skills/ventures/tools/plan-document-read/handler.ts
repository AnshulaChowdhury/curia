// skills/ventures/tools/plan-document-read/handler.ts
//
// The files the owner attached to the web chat the request came from, for the Project Manager setting a business up from
// a plan (ADR-096). Read-only. The chat is taken from the delegation record that only `delegate` writes, never from the
// model's input, so a request cannot reach another chat's files.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { delegationOriginChannelId, delegationOriginConversationId } from '../../../../src/agents/delegated-task-context.js';
import { ChatFileError } from '../../../../src/chat-files/file-format.js';

export class PlanDocumentReadHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'plan-document-read requires venturesAssistant capability' };
    const conversationId = delegationOriginConversationId(ctx.taskMetadata);
    if (ctx.channelId !== 'internal' || !conversationId || delegationOriginChannelId(ctx.taskMetadata) !== 'web') {
      return { success: false, error: 'Attached files can only be read when the owner asks from the web chat they are attached to' };
    }
    const fileId = ctx.input['fileId'];
    try {
      if (fileId === undefined || fileId === null || fileId === '') {
        const attached = await assistant.attachments(conversationId);
        return { success: true, data: { attached, ...(attached.length === 0 ? { note: 'Nothing is attached to this chat. Ask the owner to attach the plan with the paperclip in the chat.' } : {}) } };
      }
      return { success: true, data: await assistant.readDocument(conversationId, fileId, ctx.input['from']) };
    } catch (err) {
      if (err instanceof ChatFileError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'plan-document-read failed');
      return { success: false, error: 'The attached files could not be read just now' };
    }
  }
}
