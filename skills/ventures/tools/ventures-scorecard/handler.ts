// skills/ventures/tools/ventures-scorecard/handler.ts — a business's weekly scorecard, for the projects assistant (ADR-096). Read-only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';

export class VenturesScorecardHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-scorecard requires venturesAssistant capability' };
    try {
      return { success: true, data: await assistant.scorecard(String(ctx.input['businessId'] ?? ''), ctx.input['weeks']) };
    } catch (err) {
      if (err instanceof VentureError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'ventures-scorecard failed');
      return { success: false, error: 'The scorecard could not be read just now' };
    }
  }
}
