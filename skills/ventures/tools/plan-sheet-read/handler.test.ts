import { describe, it, expect, vi } from 'vitest';
import { PlanSheetReadHandler } from './handler.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const origin = (channelId: string) => ({ delegationOrigin: { conversationId: 'chat-1', channelId, agentId: 'coordinator' } });
const sheet = { sheet: 'pro-forma', savedAt: '2026-12-04T10:00:00Z', allTabs: [{ tab: 'P&L', cells: 2 }], totalCells: 2, tabs: [{ tab: 'P&L', values: { A1: 'Revenue', B1: 2400000 } }], next: null, warnings: [] };
const run = async (input: Record<string, unknown>, over: Partial<ToolContext> = {}, readSheet = vi.fn().mockResolvedValue(sheet)) => {
  const ctx = { input, log: createSilentLogger(), channelId: 'internal', taskMetadata: origin('web'), venturesAssistant: { readSheet }, ...over } as unknown as ToolContext;
  return { result: await new PlanSheetReadHandler().execute(ctx), readSheet };
};

describe('plan-sheet-read', () => {
  it('fails closed without the venturesAssistant capability', async () => {
    expect((await run({}, { venturesAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('venturesAssistant') });
  });
  it('reads the spreadsheet attached to the chat the delegation came from, without a raw UTC time', async () => {
    const { result, readSheet } = await run({ from: 500 });
    expect(readSheet).toHaveBeenCalledWith('chat-1', 500);
    const { savedAt: _savedAt, ...rest } = sheet;
    expect(result).toEqual({ success: true, data: { attached: true, ...rest } });
  });
  it('says when nothing is attached', async () => {
    expect((await run({}, {}, vi.fn().mockResolvedValue(null))).result).toEqual({ success: true, data: { attached: false } });
  });
  it('refuses anything but a delegated request from the web chat', async () => {
    for (const over of [{ taskMetadata: origin('email') }, { channelId: 'web' }]) {
      const { result, readSheet } = await run({}, over);
      expect(result.success).toBe(false);
      expect(readSheet).not.toHaveBeenCalled();
    }
  });
  it('passes on a plain refusal but not the cause of a failure', async () => {
    expect((await run({}, {}, vi.fn().mockRejectedValue(new BudgetError('That sheet is too large')))).result).toEqual({ success: false, error: 'That sheet is too large' });
    expect((await run({}, {}, vi.fn().mockRejectedValue(new Error('db')))).result).toEqual({ success: false, error: 'The spreadsheet could not be read just now' });
  });
});
