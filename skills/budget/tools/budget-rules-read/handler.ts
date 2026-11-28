// skills/budget/tools/budget-rules-read/handler.ts
//
// What the specialist needs to write categorisation rules (ADR-074). Reads only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';

export class BudgetRulesReadHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.budgetRuleAssistant;
    if (!assistant) return { success: false, error: 'budget-rules-read requires budgetRuleAssistant capability' };
    const { search, offset } = ctx.input;
    if (search !== undefined && typeof search !== 'string') return { success: false, error: 'search must be text' };
    if (offset !== undefined && !(typeof offset === 'number' && Number.isInteger(offset) && offset >= 0)) {
      return { success: false, error: 'offset must be a whole number, zero or more' };
    }
    try {
      return { success: true, data: await assistant.read({ search, offset }) };
    } catch (err) {
      ctx.log.error({ err }, 'budget-rules-read failed');
      return { success: false, error: 'The rules could not be read just now' };
    }
  }
}
