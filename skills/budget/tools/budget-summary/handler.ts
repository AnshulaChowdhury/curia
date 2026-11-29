// skills/budget/tools/budget-summary/handler.ts
//
// The budget specialist's month overview (ADR-062). Read-only: BudgetReader has no method that changes anything.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { monthOf } from '../../../../src/budget/month.js';
import { readLabels } from '../../label-input.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';

export class BudgetSummaryHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const reader = ctx.budgetReader;
    if (!reader) return { success: false, error: 'budget-summary requires budgetReader capability' };
    const month = monthOf(ctx.input['month'], ctx.timezone ?? 'UTC');
    if (!month) return { success: false, error: 'month must be YYYY-MM' };
    const wanted = readLabels(ctx.input['labels']);
    if (!wanted.ok) return { success: false, error: wanted.error };
    try {
      return { success: true, data: wanted.labels ? await reader.summary(month, wanted.labels) : await reader.summary(month) };
    } catch (err) {
      // An unknown label: the message names the ones there are, so the specialist can ask.
      if (err instanceof BudgetError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'budget-summary failed');
      return { success: false, error: 'The budget could not be read just now' };
    }
  }
}
