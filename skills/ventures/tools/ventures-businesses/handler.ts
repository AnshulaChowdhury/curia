// skills/ventures/tools/ventures-businesses/handler.ts — the owner's businesses, for the projects assistant (ADR-096). Read-only.

import type { ToolHandler, ToolContext, ToolResult } from '../../../../src/skills/types.js';

export class VenturesBusinessesHandler implements ToolHandler {
  async execute(ctx: ToolContext): Promise<ToolResult> {
    const assistant = ctx.venturesAssistant;
    if (!assistant) return { success: false, error: 'ventures-businesses requires venturesAssistant capability' };
    try {
      return { success: true, data: await assistant.businesses() };
    } catch (err) {
      ctx.log.error({ err }, 'ventures-businesses failed');
      return { success: false, error: 'The businesses could not be read just now' };
    }
  }
}
