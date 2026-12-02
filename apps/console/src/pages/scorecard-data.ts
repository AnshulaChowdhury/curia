// Data access for a business's weekly scorecard: the owner-only routes in src/channels/http/routes/ventures-scorecard.ts
// (ADR-089). Pages never fetch directly. Everything here is text and numbers the owner wrote: React renders them as plain text.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';
import type { Person } from './traction-data.js';
import type { Issue } from './issues-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type Unit = 'currency' | 'count' | 'percent' | 'hours' | 'number';
export const UNIT_LABEL: Record<Unit, string> = { currency: 'Money', count: 'Count', percent: 'Percent', hours: 'Hours', number: 'Number' };
export type Direction = 'at_least' | 'at_most' | 'between';
export const DIRECTION_LABEL: Record<Direction, string> = { at_least: 'At least', at_most: 'At most', between: 'Between' };

export interface Measurable {
  id: string; nodeId: string; name: string; unit: Unit; currency: string | null; direction: Direction; target: number | null; targetHigh: number | null;
  owner: Person; summable: boolean; timeAgg: 'sum' | 'last' | 'avg'; sourceKind: 'manual' | 'rollup' | 'connector'; position: number; archivedAt: string | null;
  source?: { sourceId: string; measureKey: string; params: Record<string, string> } | null;
}
/** What a data source said for a week. */
export interface PulledValue { value: number | null; state: 'ok' | 'partial' | 'missing'; provisional: boolean }
export interface Cell {
  value: number | null; entered: boolean; reported?: { have: number; total: number }; onTrack: boolean | null;
  /** For a measurable pulled from a source: what the source said. `value` is the owner's number when they typed one. */
  pulled?: PulledValue | null;
}
export interface ScorecardRow extends Measurable {
  members: Array<{ id: string; name: string; nodeId: string; nodeName: string }>;
  cells: Record<string, Cell>;
}
export interface Candidate { id: string; name: string; nodeId: string; nodeName: string; unit: Unit; currency: string | null; sourceKind: 'manual' | 'rollup' | 'connector' }
export interface Scorecard {
  node: { id: string; name: string; timezone: string | null };
  currentWeek: string;
  weeks: string[];
  rows: ScorecardRow[];
  candidates: Candidate[];
}

export interface MeasurableInput {
  name?: string; unit?: Unit; currency?: string; direction?: Direction; target?: number | null; targetHigh?: number | null; owner?: Person;
  summable?: boolean; timeAgg?: 'sum' | 'last' | 'avg'; memberIds?: string[];
  /** Pull the number from a data source instead of typing it. */
  source?: { sourceId: string; measureKey: string; params?: Record<string, string> };
}

export function createScorecardClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;
  const m = (id: string) => `/api/ventures/measurables/${encodeURIComponent(id)}`;

  return {
    /** The scorecard ending with the week given (the current one when none), and the businesses, for the heading. */
    loadScorecard: (id: string, ending?: string) => load<{ card: Scorecard; nodes: VentureNode[] }>('the scorecard', async () => {
      const [card, nodes] = await Promise.all([
        call<Scorecard>(`${node(id)}/scorecard${ending ? `?ending=${encodeURIComponent(ending)}` : ''}`),
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
      ]);
      return { card, nodes: nodes.nodes };
    }),
    async createMeasurable(nodeId: string, input: MeasurableInput): Promise<Measurable> {
      return (await call<{ measurable: Measurable }>(`${node(nodeId)}/measurables`, 'POST', input)).measurable;
    },
    async updateMeasurable(id: string, patch: MeasurableInput): Promise<Measurable> {
      return (await call<{ measurable: Measurable }>(m(id), 'PATCH', patch)).measurable;
    },
    async archiveMeasurable(id: string): Promise<Measurable> {
      return (await call<{ measurable: Measurable }>(`${m(id)}/archive`, 'POST')).measurable;
    },
    async restoreMeasurable(id: string): Promise<Measurable> {
      return (await call<{ measurable: Measurable }>(`${m(id)}/restore`, 'POST')).measurable;
    },
    /** Type in the number for a week, or pass null to clear it. */
    async setValue(id: string, week: string, value: number | null): Promise<Cell> {
      return (await call<{ cell: Cell }>(`${m(id)}/values/${encodeURIComponent(week)}`, 'PUT', { value })).cell;
    },
    async setMembers(id: string, memberIds: string[]): Promise<Measurable> {
      return (await call<{ measurable: Measurable }>(`${m(id)}/members`, 'PUT', { memberIds })).measurable;
    },
    async raiseIssue(id: string, week: string): Promise<Issue> {
      return (await call<{ issue: Issue }>(`${m(id)}/issue`, 'POST', { week })).issue;
    },
  };
}

export type ScorecardClient = ReturnType<typeof createScorecardClient>;
export const scorecardClient: ScorecardClient = createScorecardClient();
export type { VentureLoad };
