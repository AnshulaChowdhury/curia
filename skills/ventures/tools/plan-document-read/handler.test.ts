import { describe, it, expect, vi } from 'vitest';
import { PlanDocumentReadHandler } from './handler.js';
import { ChatFileError } from '../../../../src/chat-files/file-format.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const attached = [{ id: 'f-1', filename: 'plan.pdf', format: 'pdf', kind: 'document', ready: true, pages: 12, characters: 30_000 }];
const part = { fileId: 'f-1', filename: 'plan.pdf', format: 'pdf', pages: 12, totalCharacters: 30_000, from: 0, text: '[Page 1]\n# Plan', next: null, warnings: [] };
const run = async (input: Record<string, unknown>, over: Partial<ToolContext> = {}, assistant = { attachments: vi.fn().mockResolvedValue(attached), readDocument: vi.fn().mockResolvedValue(part) }) => {
  const ctx = { input, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), venturesAssistant: assistant, ...over } as unknown as ToolContext;
  return { result: await new PlanDocumentReadHandler().execute(ctx), assistant };
};

describe('plan-document-read', () => {
  it('fails closed without the venturesAssistant capability', async () => {
    expect((await run({}, { venturesAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('venturesAssistant') });
  });
  it('lists the files attached to the chat the delegation came from, and says what to do when there are none', async () => {
    const { result, assistant } = await run({});
    expect(assistant.attachments).toHaveBeenCalledWith('chat-1');
    expect(result).toEqual({ success: true, data: { attached } });
    const none = await run({}, {}, { attachments: vi.fn().mockResolvedValue([]), readDocument: vi.fn() });
    expect(none.result).toMatchObject({ success: true, data: { attached: [], note: expect.stringContaining('paperclip') } });
  });
  it('reads a document from where the last read stopped', async () => {
    const { result, assistant } = await run({ fileId: 'f-1', from: 30_000 });
    expect(assistant.readDocument).toHaveBeenCalledWith('chat-1', 'f-1', 30_000);
    expect(result).toEqual({ success: true, data: part });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('signal') }, { taskMetadata: undefined }, { channelId: 'scheduler' }]) {
      const { result, assistant } = await run({}, over);
      expect(result.success).toBe(false);
      expect(assistant.attachments).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    const refused = await run({ fileId: 'f-9' }, {}, { attachments: vi.fn(), readDocument: vi.fn().mockRejectedValue(new ChatFileError('No such document is attached to this chat', 'not_found')) });
    expect(refused.result).toEqual({ success: false, error: 'No such document is attached to this chat' });
    const failed = await run({}, {}, { attachments: vi.fn().mockRejectedValue(new Error('connection refused')), readDocument: vi.fn() });
    expect(failed.result).toEqual({ success: false, error: 'The attached files could not be read just now' });
  });
});
