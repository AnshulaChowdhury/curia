import { describe, it, expect, vi } from 'vitest';
import { VenturesProposeHandler } from './handler.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const changes = [{ kind: 'todo', title: 'Call the supplier', owner: 'owner' }];
const run = async (over: Partial<ToolContext>, propose = vi.fn().mockResolvedValue({ id: 'p', changes: 1, business: 'Acme Works', openChoices: 0 })) => {
  const ctx = { input: { businessId: 'b-1', summary: 'one to-do', changes }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), venturesAssistant: { propose }, ...over } as unknown as ToolContext;
  return { result: await new VenturesProposeHandler().execute(ctx), propose };
};

describe('ventures-propose', () => {
  it('fails closed without the venturesAssistant capability', async () => {
    expect((await run({ venturesAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('venturesAssistant') });
  });
  it('proposes into the chat the delegation came from, and says nothing has changed', async () => {
    const { result, propose } = await run({});
    expect(propose).toHaveBeenCalledWith('chat-1', 'b-1', 'one to-do', changes, undefined);
    expect(result).toMatchObject({ success: true, data: { proposed: true, status: expect.stringContaining('NOTHING HAS BEEN CHANGED YET'), business: 'Acme Works', changes: 1, openChoices: 0 } });
    expect((result as { data: Record<string, unknown> }).data['questions']).toBeUndefined();
  });
  it('passes on the files it came from, and tells the agent to ask first when the files disagree', async () => {
    const files = [{ fileId: 'f-1', kind: 'business_plan' }];
    const propose = vi.fn().mockResolvedValue({ id: 'p', changes: 3, business: 'Acme Works', openChoices: 2 });
    const ctx = { input: { businessId: 'b-1', changes, sourceFileIds: files }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), venturesAssistant: { propose } } as unknown as ToolContext;
    const result = await new VenturesProposeHandler().execute(ctx);
    expect(propose).toHaveBeenCalledWith('chat-1', 'b-1', undefined, changes, files);
    expect(result).toMatchObject({ success: true, data: { openChoices: 2, questions: expect.stringContaining('do not say which you think is right') } });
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
  it('tells the agent what the check of a pro forma found, and to fix the assumptions, never the targets', async () => {
    const calibration = { tolerancePct: 2, matched: 1, off: 1, results: [
      { metric: 'revenue', year: 1, valueCents: 6000000, modelCents: 6000000, diffPct: 0, matches: true, source: 'P&L!C5' },
      { metric: 'netIncome', year: 1, valueCents: 1000000, modelCents: 500000, diffPct: -50, matches: false, source: 'P&L!C20' },
    ] };
    const propose = vi.fn().mockResolvedValue({ id: 'p', changes: 1, business: 'Acme Works', openChoices: 0, calibration });
    const ctx = { input: { businessId: 'b-1', changes }, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), venturesAssistant: { propose } } as unknown as ToolContext;
    const result = await new VenturesProposeHandler().execute(ctx);
    expect(result).toMatchObject({ success: true, data: { proFormaCheck: {
      matched: 1, off: 1, offTotals: [{ metric: 'netIncome', year: 1, spreadsheet: 10000, model: 5000, diffPct: -50, source: 'P&L!C20' }],
      instruction: expect.stringContaining('Never change a target to make it match'),
    } } });
  });
});
