import { describe, it, expect, vi } from 'vitest';
import { VenturesOverviewHandler } from './handler.js';
import { VenturesScorecardHandler } from '../ventures-scorecard/handler.js';
import { VenturesBusinessesHandler } from '../ventures-businesses/handler.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { ToolContext } from '../../../../src/skills/types.js';
import { createSilentLogger } from '../../../../src/logger.js';

const ctx = (assistant: unknown, input: Record<string, unknown> = { businessId: 'b-1' }) =>
  ({ input, log: createSilentLogger(), venturesAssistant: assistant } as unknown as ToolContext);

describe('the projects reading tools', () => {
  it('fail closed without the capability', async () => {
    for (const h of [new VenturesOverviewHandler(), new VenturesScorecardHandler(), new VenturesBusinessesHandler()]) {
      expect(await h.execute(ctx(undefined))).toEqual({ success: false, error: expect.stringContaining('venturesAssistant') });
    }
  });
  it('read through the assistant and pass the ids on', async () => {
    const overview = vi.fn().mockResolvedValue({ goals: [] });
    const scorecard = vi.fn().mockResolvedValue({ measurables: [] });
    const businesses = vi.fn().mockResolvedValue({ businesses: [] });
    expect(await new VenturesOverviewHandler().execute(ctx({ overview }))).toEqual({ success: true, data: { goals: [] } });
    expect(overview).toHaveBeenCalledWith('b-1');
    await new VenturesScorecardHandler().execute(ctx({ scorecard }, { businessId: 'b-1', weeks: 4 }));
    expect(scorecard).toHaveBeenCalledWith('b-1', 4);
    expect(await new VenturesBusinessesHandler().execute(ctx({ businesses }))).toEqual({ success: true, data: { businesses: [] } });
  });
  it('say what is wrong with a request but not what went wrong inside', async () => {
    expect(await new VenturesOverviewHandler().execute(ctx({ overview: vi.fn().mockRejectedValue(new VentureError('No such business', 'not_found')) }))).toEqual({ success: false, error: 'No such business' });
    expect(await new VenturesScorecardHandler().execute(ctx({ scorecard: vi.fn().mockRejectedValue(new Error('db down')) }))).toEqual({ success: false, error: 'The scorecard could not be read just now' });
  });
});
