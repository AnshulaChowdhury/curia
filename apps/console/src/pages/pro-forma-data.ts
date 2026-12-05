// The owner-only /api/ventures/nodes/:id/pro-forma routes: a business's pro forma (ADR-099). Money is in the currency's
// units on the way in and on the way out of the assumptions; the statements come back in cents.

import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface PeriodLines {
  period: string;
  revenue: number; cogs: number; grossProfit: number; payroll: number; expenses: number; ebitda: number;
  depreciation: number; ebit: number; interest: number; pretax: number; tax: number; netIncome: number;
  changeReceivables: number; changeInventory: number; changePayables: number; operating: number;
  capex: number; investing: number; equityIn: number; loansIn: number; loansRepaid: number; financing: number;
  netCash: number; cashStart: number; cashEnd: number;
  cash: number; receivables: number; inventory: number; fixedAssets: number; totalAssets: number;
  payables: number; debt: number; totalLiabilities: number; equity: number; totalLiabilitiesAndEquity: number;
}
export interface Statements {
  currency: string; months: PeriodLines[]; years: PeriodLines[];
  checks: { balanced: boolean; largestGapCents: number; lowestCash: { period: string; cents: number }; firstNegativeCash: string | null };
}
export type Metric = 'revenue' | 'grossProfit' | 'ebitda' | 'netIncome' | 'cash' | 'totalAssets' | 'debt' | 'equity';
export const METRIC_LABEL: Record<Metric, string> = {
  revenue: 'Revenue', grossProfit: 'Gross profit', ebitda: 'EBITDA', netIncome: 'Net income', cash: 'Cash at year end',
  totalAssets: 'Total assets', debt: 'Debt at year end', equity: 'Equity at year end',
};
export interface Calibration {
  tolerancePct: number; matched: number; off: number;
  results: Array<{ metric: Metric; year: number; valueCents: number; modelCents: number; diffPct: number | null; matches: boolean; source: string }>;
}
/** The assumptions as the form edits them: money in the currency's units. */
export type Assumptions = Record<string, unknown>;
export interface ProFormaVersion {
  version: number; status: 'draft' | 'current' | 'superseded'; assumptions: Assumptions;
  targets: Array<{ metric: Metric; year: number; value: number; source: string }>;
  origin: string; revision: number; adoptedAt: string | null; updatedAt: string; statements: Statements; calibration: Calibration | null;
}
export interface ProFormaView {
  current: ProFormaVersion | null; draft: ProFormaVersion | null;
  history: Array<{ version: number; status: string; adoptedAt: string | null; origin: string }>;
}

export function createProFormaClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const base = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}/pro-forma`;
  return {
    loadProForma: (nodeId: string) => load<{ proForma: ProFormaView; nodes: VentureNode[] }>('the pro forma', async () => {
      const [proForma, nodes] = await Promise.all([
        call<ProFormaView>(base(nodeId)),
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
      ]);
      return { proForma, nodes: nodes.nodes };
    }),
    async saveDraft(nodeId: string, assumptions: Assumptions, targets: ProFormaVersion['targets'], expectedRevision: number | null): Promise<ProFormaVersion> {
      return (await call<{ draft: ProFormaVersion }>(`${base(nodeId)}/draft`, 'PUT', { assumptions, targets, expectedRevision })).draft;
    },
    async discardDraft(nodeId: string): Promise<void> { await call(`${base(nodeId)}/draft`, 'DELETE'); },
    async adopt(nodeId: string, expectedRevision: number): Promise<ProFormaVersion> {
      return (await call<{ current: ProFormaVersion }>(`${base(nodeId)}/adopt`, 'POST', { expectedRevision })).current;
    },
    async saveToFiles(nodeId: string, version?: number): Promise<{ fileId: string; filename: string; alreadyThere: boolean }> {
      return call(`${base(nodeId)}/save-to-files`, 'POST', version === undefined ? {} : { version });
    },
    workbookHref: (nodeId: string, version?: number) => `${base(nodeId)}/workbook${version === undefined ? '' : `?version=${version}`}`,
  };
}

export type ProFormaClient = ReturnType<typeof createProFormaClient>;
export const proFormaClient: ProFormaClient = createProFormaClient();
export type { VentureLoad };

/** A first draft for a business with none: three years from next month, nothing assumed yet. */
export function blankAssumptions(today = new Date()): Assumptions {
  const next = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  return {
    startMonth: `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`, years: 3, currency: 'USD', taxRatePct: 0,
    opening: { cash: 0, receivables: 0, inventory: 0, fixedAssets: 0, fixedAssetsLifeMonths: 60, payables: 0, debt: 0, debtAnnualRatePct: 0, debtRemainingMonths: 60 },
    revenue: [], staff: [], expenses: [], capex: [], equity: [], loans: [],
    workingCapital: { receivableDays: 0, inventoryDays: 0, payableDays: 0 },
  };
}
