// Data access for the scorecard's data sources: the owner-only routes in src/channels/http/routes/ventures-metrics.ts (ADR-092).
// Pages never fetch directly. Everything here is text and numbers; React renders it as plain text.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad } from './venture-data.js';
import type { Unit } from './scorecard-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type SourceKind = 'quickbooks';
export const SOURCE_LABEL: Record<SourceKind, string> = { quickbooks: 'QuickBooks' };

export interface Source {
  id: string; kind: SourceKind; name: string; enabled: boolean; lastSuccessAt: string | null; lastError: string | null;
  consecutiveFailures: number; nextAttemptAt: string; measurables: number; createdAt: string;
}
export interface Measure { key: string; label: string; unit: Unit; summable: boolean; timeAgg: 'sum' | 'last' | 'avg'; captureOnly: boolean; params: string[] }
export interface Sources { sources: Source[]; measures: Record<SourceKind, Measure[]>; available: SourceKind[] }
export interface Run {
  id: string; sourceId: string; trigger: 'schedule' | 'manual' | 'backfill'; status: 'running' | 'ok' | 'failed' | 'expired';
  windowStart: string | null; windowEnd: string | null; startedAt: string; finishedAt: string | null; measurables: number; pointsWritten: number; error: string | null;
}
export interface SourceOptions {
  connected: boolean; message: string | null; currency: string | null;
  choices: Record<string, Array<{ id: string; name: string }>>;
}

export function createMetricsClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const s = (id: string) => `/api/ventures/sources/${encodeURIComponent(id)}`;
  return {
    loadSources: () => load<Sources>('the data sources', () => call<Sources>('/api/ventures/sources')),
    async createSource(kind: SourceKind): Promise<Source> {
      return (await call<{ source: Source }>('/api/ventures/sources', 'POST', { kind })).source;
    },
    async updateSource(id: string, patch: { enabled?: boolean; name?: string }): Promise<Source> {
      return (await call<{ source: Source }>(s(id), 'PATCH', patch)).source;
    },
    /** What the source can be asked about, read live from it. */
    loadOptions: (id: string) => load<SourceOptions>('what the source offers', async () => (await call<{ options: SourceOptions }>(`${s(id)}/options`)).options),
    loadRuns: (id: string) => load<Run[]>('the runs', async () => (await call<{ runs: Run[] }>(`${s(id)}/runs`)).runs),
    /** Read now (the last few weeks), or read that many weeks back. Answers at once; the reading goes on in the background. */
    async runSource(id: string, weeks?: number): Promise<Run> {
      return (await call<{ run: Run }>(`${s(id)}/run`, 'POST', weeks === undefined ? {} : { weeks })).run;
    },
  };
}

export type MetricsClient = ReturnType<typeof createMetricsClient>;
export const metricsClient: MetricsClient = createMetricsClient();
export type { VentureLoad };
