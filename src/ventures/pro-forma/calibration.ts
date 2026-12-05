// calibration.ts — how close the built-in model comes to a pro forma the owner uploaded (ADR-099). When assumptions are
// read from a spreadsheet, the spreadsheet's own totals come with them as targets, each with the cell it came from. The
// model is worked out from the assumptions and each target is compared with the model's figure for the same year, here
// in code: an agent's say-so is never the check. A target within the tolerance matches; anything further is shown with
// how far off it is.

import { VentureError } from '../venture-error.js';
import { words } from '../vision-content.js';
import type { PeriodLines, Statements } from './engine.js';

export const METRICS = ['revenue', 'grossProfit', 'ebitda', 'netIncome', 'cash', 'totalAssets', 'debt', 'equity'] as const;
export type Metric = (typeof METRICS)[number];
export const METRIC_LABEL: Record<Metric, string> = {
  revenue: 'Revenue', grossProfit: 'Gross profit', ebitda: 'EBITDA', netIncome: 'Net income', cash: 'Cash at year end',
  totalAssets: 'Total assets', debt: 'Debt at year end', equity: 'Equity at year end',
};
/** Within this percent of the spreadsheet's figure counts as matching. */
export const DEFAULT_TOLERANCE_PCT = 2;
export const MAX_TARGETS = 60;

export interface CalibrationTarget { metric: Metric; year: number; valueCents: number; source: string }
export interface CalibrationResult extends CalibrationTarget {
  modelCents: number;
  /** How far the model is from the spreadsheet, as a percent of the spreadsheet's figure; null when that is zero. */
  diffPct: number | null;
  matches: boolean;
}
export interface Calibration { tolerancePct: number; results: CalibrationResult[]; matched: number; off: number }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The targets to store, or a VentureError saying what is wrong. `years` is the pro forma's horizon. */
export function cleanTargets(input: unknown, years: number): CalibrationTarget[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new VentureError('Calibration targets must be a list');
  if (input.length > MAX_TARGETS) throw new VentureError(`At most ${MAX_TARGETS} calibration targets`);
  const seen = new Set<string>();
  return input.map((raw: unknown, i) => {
    if (!isObj(raw)) throw new VentureError(`Target ${i + 1} must be an object`);
    const metric = raw['metric'];
    if (!(METRICS as readonly unknown[]).includes(metric)) throw new VentureError(`Target ${i + 1}: metric must be one of ${METRICS.join(', ')}`);
    const year = raw['year'];
    if (typeof year !== 'number' || !Number.isInteger(year) || year < 1 || year > years) throw new VentureError(`Target ${i + 1}: year must be 1 to ${years}, the pro forma's own year counted from its first month, not a calendar year`);
    const value = raw['value'];
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e11) throw new VentureError(`Target ${i + 1}: value must be a number in the currency's units`);
    const source = words(raw['source'], `Target ${i + 1}'s source`, 200);
    if (source === '') throw new VentureError(`Target ${i + 1} needs its source: the file and the cell or page`);
    const key = `${String(metric)}:${year}`;
    if (seen.has(key)) throw new VentureError(`Target ${i + 1}: ${String(metric)} for year ${year} is given twice`);
    seen.add(key);
    return { metric: metric as Metric, year, valueCents: Math.round(value * 100), source };
  });
}

const figure = (row: PeriodLines, metric: Metric): number => row[metric];

/** Each target against the model's figure for the same year. */
export function calibrate(statements: Statements, targets: CalibrationTarget[], tolerancePct = DEFAULT_TOLERANCE_PCT): Calibration {
  const results = targets.map((t): CalibrationResult => {
    const row = statements.years[t.year - 1];
    if (!row) throw new VentureError(`The pro forma has no year ${t.year}`);
    const modelCents = figure(row, t.metric);
    const gap = modelCents - t.valueCents;
    if (t.valueCents === 0) {
      // Nothing to take a percent of: a match is the model being within a currency unit of zero.
      return { ...t, modelCents, diffPct: null, matches: Math.abs(gap) <= 100 };
    }
    const diffPct = Math.round((gap / Math.abs(t.valueCents)) * 10_000) / 100;
    return { ...t, modelCents, diffPct, matches: Math.abs(diffPct) <= tolerancePct };
  });
  const matched = results.filter(r => r.matches).length;
  return { tolerancePct, results, matched, off: results.length - matched };
}
