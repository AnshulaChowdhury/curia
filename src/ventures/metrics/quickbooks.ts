// quickbooks.ts — the QuickBooks connector (ADR-092): the profit and loss for each week, and a few balances, read through
// Curia's one QuickBooks connection and nothing else. It reads reports only; it creates, changes and deletes nothing, and it
// never touches the tokens (the connection refreshes them, one caller at a time).
//
// A week's figures come from the profit and loss report for that Monday-to-Sunday range on the accrual basis, filtered to the
// location and class the measurable names. One report answers every profit-and-loss measure for the same location and class, so
// a run makes one call per week for each distinct choice, not one per measurable. Balances (cash, receivable, payable) are read
// as of today and kept for the current week only: the books cannot say what they were on a past day without a different report.

import type { Logger } from '../../logger.js';
import type { QboConnection } from '../../quickbooks/qbo-connection.js';
import type { ExpenseQboLists } from '../../expenses/qbo-lists.js';
import { VentureError } from '../venture-error.js';
import { sundayOf } from '../weeks.js';
import { PROVISIONAL_DAYS, type CollectContext, type CollectRequest, type MeasureSpec, type MetricConnector, type Point, type SourceOptions } from './connector.js';

type Qbo = Pick<QboConnection, 'api' | 'status'>;
type Lists = Pick<ExpenseQboLists, 'lists'>;

/** The report group each measure reads, and which report it is in. */
const PROFIT_AND_LOSS: Record<string, { group: string }> = {
  revenue: { group: 'Income' },
  cost_of_goods_sold: { group: 'COGS' },
  gross_profit: { group: 'GrossProfit' },
  expenses: { group: 'Expenses' },
  net_operating_income: { group: 'NetOperatingIncome' },
  net_income: { group: 'NetIncome' },
};
const BALANCE_SHEET: Record<string, { group: string }> = {
  cash: { group: 'BankAccounts' },
  receivable: { group: 'AR' },
  payable: { group: 'AP' },
};

const money = (key: string, label: string, captureOnly: boolean, params: readonly string[]): MeasureSpec =>
  ({ key, label, unit: 'currency', summable: true, timeAgg: captureOnly ? 'last' : 'sum', captureOnly, params });

export const QUICKBOOKS_MEASURES: readonly MeasureSpec[] = [
  money('revenue', 'Revenue', false, ['location', 'class']),
  money('cost_of_goods_sold', 'Cost of goods sold', false, ['location', 'class']),
  money('gross_profit', 'Gross profit', false, ['location', 'class']),
  money('expenses', 'Expenses', false, ['location', 'class']),
  money('net_operating_income', 'Net operating income', false, ['location', 'class']),
  money('net_income', 'Net income', false, ['location', 'class']),
  money('cash', 'Cash in the bank', true, []),
  money('receivable', 'Money owed to the company', true, []),
  money('payable', 'Money the company owes', true, []),
];

const ID = /^[0-9]{1,20}$/;

interface ReportRow { type?: string; group?: string; Summary?: { ColData?: Array<{ value?: string }> }; ColData?: Array<{ value?: string }>; Rows?: { Row?: ReportRow[] } }
interface Report { Header?: { Option?: Array<{ Name?: string; Value?: string }> }; Rows?: { Row?: ReportRow[] } }

/** Depth-first: the first row in the report with this group, and the total it carries (null when it has none). */
export function groupTotal(report: Report, group: string): number | null | undefined {
  const walk = (rows: ReportRow[] | undefined): number | null | undefined => {
    for (const row of rows ?? []) {
      if (row.group === group) {
        const cell = row.Summary?.ColData?.[1]?.value ?? row.ColData?.[1]?.value;
        if (cell === undefined || cell === '') return null;
        const n = Number(cell);
        return Number.isFinite(n) ? n : null;
      }
      const inner = walk(row.Rows?.Row);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  return walk(report.Rows?.Row);
}

/** True when QuickBooks says the report has nothing in it for the range. */
export const hasNoData = (report: Report): boolean =>
  (report.Header?.Option ?? []).some(o => o.Name === 'NoReportData' && String(o.Value).toLowerCase() === 'true');

const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

export class QuickBooksConnector implements MetricConnector {
  readonly kind = 'quickbooks' as const;

  constructor(private readonly qbo: Qbo, private readonly lists: Lists, private readonly logger: Logger) {}

  measures(): readonly MeasureSpec[] { return QUICKBOOKS_MEASURES; }

  async discover(): Promise<SourceOptions> {
    const status = await this.qbo.status();
    if (!status.connected) {
      return { connected: false, message: status.configured ? 'QuickBooks is not connected. Press Connect on the API connections page.' : 'QuickBooks is not set up on the API connections page.', currency: null, choices: { location: [], class: [] } };
    }
    const lists = await this.lists.lists();
    let currency: string | null = null;
    try {
      const prefs = (await this.qbo.api('GET', 'query', { query: 'select * from Preferences' })) as {
        QueryResponse?: { Preferences?: Array<{ CurrencyPrefs?: { HomeCurrency?: { value?: string } } }> };
      };
      currency = prefs.QueryResponse?.Preferences?.[0]?.CurrencyPrefs?.HomeCurrency?.value ?? null;
    } catch (err) {
      this.logger.warn({ err }, 'ventures quickbooks: could not read the home currency');
    }
    return { connected: lists.connected, message: lists.message, currency, choices: { location: lists.locations, class: lists.classes } };
  }

  validate(measureKey: string, params: unknown): Record<string, string> {
    const spec = QUICKBOOKS_MEASURES.find(m => m.key === measureKey);
    if (!spec) throw new VentureError(`QuickBooks does not offer "${measureKey}"`);
    if (params === undefined || params === null) return {};
    if (typeof params !== 'object' || Array.isArray(params)) throw new VentureError('params must be an object');
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      if (!spec.params.includes(key)) throw new VentureError(`${spec.label} does not take "${key}"`);
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string' || !ID.test(value)) throw new VentureError(`${key} must be a QuickBooks id`);
      out[key] = value;
    }
    return out;
  }

  async collect(requests: CollectRequest[], weeks: string[], ctx: CollectContext): Promise<void> {
    const profit = requests.filter(r => r.measureKey in PROFIT_AND_LOSS);
    const balances = requests.filter(r => r.measureKey in BALANCE_SHEET);
    const current = weeks[weeks.length - 1];

    // One report per week for each distinct location and class, answering every measure that shares them.
    const groups = new Map<string, { params: Record<string, string>; requests: CollectRequest[] }>();
    for (const r of profit) {
      const key = `${r.params['location'] ?? ''}|${r.params['class'] ?? ''}`;
      const g = groups.get(key) ?? { params: r.params, requests: [] };
      g.requests.push(r);
      groups.set(key, g);
    }

    for (const week of weeks) {
      ctx.signal.throwIfAborted();
      const end = sundayOf(week);
      const open = end >= ctx.today; // the week is not over: read what there is so far
      const provisional = dayDiff(ctx.today, end) < PROVISIONAL_DAYS;
      const points: Point[] = [];
      for (const { params, requests: mine } of groups.values()) {
        const query: Record<string, string> = { start_date: week, end_date: open ? ctx.today : end, accounting_method: 'Accrual', summarize_column_by: 'Total' };
        if (params['location']) query['department'] = params['location'];
        if (params['class']) query['class'] = params['class'];
        const report = (await this.qbo.api('GET', 'reports/ProfitAndLoss', query, undefined, ctx.signal)) as Report;
        const none = hasNoData(report);
        for (const r of mine) {
          const total = none ? null : groupTotal(report, PROFIT_AND_LOSS[r.measureKey]!.group);
          // A group the report does not show (no cost of goods sold, say) is a zero for the range, not an unknown.
          const value = none ? null : total === undefined ? 0 : total;
          points.push({ measurableId: r.measurableId, week, value, state: value === null ? 'missing' : open ? 'partial' : 'ok', provisional: value !== null && provisional });
        }
      }
      if (week === current && balances.length > 0) {
        const report = (await this.qbo.api('GET', 'reports/BalanceSheet', { start_date: week, end_date: ctx.today, accounting_method: 'Accrual', summarize_column_by: 'Total' }, undefined, ctx.signal)) as Report;
        for (const r of balances) {
          const total = hasNoData(report) ? null : groupTotal(report, BALANCE_SHEET[r.measureKey]!.group);
          const value = total === undefined ? 0 : total;
          points.push({ measurableId: r.measurableId, week, value, state: value === null ? 'missing' : 'ok', provisional: false });
        }
      }
      await ctx.emit(points);
    }
  }
}
