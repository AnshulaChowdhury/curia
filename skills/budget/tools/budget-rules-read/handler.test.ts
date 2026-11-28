import { describe, it, expect, vi } from 'vitest';
import { BudgetRulesReadHandler } from './handler.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const run = async (input: Record<string, unknown>, read = vi.fn().mockResolvedValue({ merchants: [] }), over: Partial<ToolContext> = {}) => {
  const ctx = { input, log: createSilentLogger(), budgetRuleAssistant: { read }, ...over } as unknown as ToolContext;
  return { result: await new BudgetRulesReadHandler().execute(ctx), read };
};

describe('budget-rules-read', () => {
  it('fails closed without the budgetRuleAssistant capability', async () => {
    expect((await run({}, undefined, { budgetRuleAssistant: undefined })).result).toEqual({ success: false, error: expect.stringContaining('budgetRuleAssistant') });
  });
  it('passes on the search and offset, and returns what was read', async () => {
    const { result, read } = await run({ search: 'cafe', offset: 60 });
    expect(read).toHaveBeenCalledWith({ search: 'cafe', offset: 60 });
    expect(result).toEqual({ success: true, data: { merchants: [] } });
  });
  it('rejects malformed input before reading, and never passes on the cause of a failure', async () => {
    for (const input of [{ search: 3 }, { offset: -1 }, { offset: 1.5 }, { offset: '2' }]) {
      const { result, read } = await run(input);
      expect(result.success).toBe(false);
      expect(read).not.toHaveBeenCalled();
    }
    expect(JSON.stringify((await run({}, vi.fn().mockRejectedValue(new Error('password=hunter2')))).result)).not.toContain('hunter2');
  });
});
