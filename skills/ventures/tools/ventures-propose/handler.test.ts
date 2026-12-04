import { describe, it, expect, vi } from 'vitest';
import { VenturesProposeHandler } from './handler.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const changes = [{ kind: 'todo', title: 'Call the supplier', owner: 'owner' }];
const run = async (over: Partial<ToolContext>, propose = vi.fn().mockResolvedValue({ id: 'p', changes: 1, business: 'Acme Works' })) => {
  const ctx = { input: { businessId: 'b-1', summary: 'one to-do', changes }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), venturesAssistant: { propose }, ...over } as unknown as ToolContext;
  return { result: await new VenturesProposeHandler().execute(ctx), propose };
};

describe('ventures-propose', () => {
  it('fails closed without the venturesAssistant capability', async () => {
    expect((await run({ venturesAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('venturesAssistant') });
  });
  it('proposes into the chat the delegation came from, and says nothing has changed', async () => {
    const { result, propose } = await run({});
    expect(propose).toHaveBeenCalledWith('chat-1', 'b-1', 'one to-do', changes);
    expect(result).toMatchObject({ success: true, data: { proposed: true, status: expect.stringContaining('NOTHING HAS BEEN CHANGED YET'), business: 'Acme Works', changes: 1 } });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('signal') }, { taskMetadata: origin('email') }, { taskMetadata: undefined }, { channelId: 'scheduler' }, { channelId: 'web' }]) {
      const { result, propose } = await run(over);
      expect(result.success).toBe(false);
      expect(propose).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    expect((await run({}, vi.fn().mockRejectedValue(new VentureError('Give at least one change')))).result).toEqual({ success: false, error: 'Give at least one change' });
    const failed = (await run({}, vi.fn().mockRejectedValue(new Error('connection refused at db.internal')))).result;
    expect(failed).toEqual({ success: false, error: 'The proposal could not be saved just now' });
  });
});
