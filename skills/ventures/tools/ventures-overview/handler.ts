// skills/ventures/tools/ventures-overview/handler.ts — one business's plan, for the projects assistant (ADR-096). Read-only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';

export class VenturesOverviewHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-overview requires venturesAssistant capability' };
    try {
      return { success: true, data: await assistant.overview(String(ctx.input['businessId'] ?? '')) };
    } catch (err) {
      if (err instanceof VentureError) return { success: false, error: err.message };
      ctx.log.error({ err }, 'ventures-overview failed');
      return { success: false, error: 'The business could not be read just now' };
    }
  }
}
