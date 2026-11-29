// skills/budget/tools/budget-needs-review/handler.ts
//
// Personal transactions waiting for the owner (ADR-062). Read-only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { readLabels } from '../../label-input.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';

export class BudgetNeedsReviewHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const reader = ctx.budgetReader;
    if (!reader) return { success: false, error: 'budget-needs-review requires budgetReader capability' };
    const wanted = readLabels(ctx.input['labels']);
    if (!wanted.ok) return { success: false, error: wanted.error };
    const labelBy = ctx.input['labelBy'];
    if (labelBy !== undefined && labelBy !== 'account' && labelBy !== 'category') return { success: false, error: 'labelBy must be account or category' };
    try {
      const limit = typeof ctx.input['limit'] === 'number' ? ctx.input['limit'] : undefined;
      return { success: true, data: wanted.labels ? await reader.needsReview(limit, { labels: wanted.labels, labelBy }) : await reader.needsReview(limit) };
    } catch (err) {
      // An unknown label: the message names the ones there are, so the specialist can ask.
      if (err instanceof BudgetError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'budget-needs-review failed');
      return { success: false, error: 'The budget could not be read just now' };
    }
  }
}
