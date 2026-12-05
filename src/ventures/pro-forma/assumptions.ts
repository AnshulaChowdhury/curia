// assumptions.ts — what a business's pro forma is built from (ADR-099), and the one function that turns whatever arrives
// (the owner's form, a proposal the owner applied) into stored assumptions. Money is written in the currency's units
// with at most two decimals and kept as whole cents, so the statements are worked out exactly. Anything out of range is
// refused with a message saying what, never clamped; unknown fields are dropped, so the stored shape cannot drift.

import { VentureError } from '../venture-error.js';
import { words } from '../vision-content.js';

export const MAX_LINES = 30;
export const HORIZONS = [3, 5] as const;
export type Horizon = (typeof HORIZONS)[number];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_MONEY_CENTS = 1e13; // a hundred billion in the currency's units: far past any plan, short of float trouble

export interface RevenueLine {
  name: string;
  /** The month it starts, YYYY-MM. */
  startMonth: string;
  unitsPerMonth: number;
  unitPriceCents: number;
  /** Units grow by this much each month, in percent (can be negative). */
  unitGrowthPctPerMonth: number;
  /** The price rises by this much each year, in percent. */
  priceGrowthPctPerYear: number;
  /** The direct cost of each sale, as a percent of its revenue. */
  cogsPct: number;
}
export interface StaffLine { role: string; count: number; monthlySalaryCents: number; startMonth: string; endMonth: string | null; burdenPct: number }
export interface ExpenseLine {
  name: string;
  kind: 'fixed' | 'percent_of_revenue';
  /** For fixed: per month. */
  monthlyCents: number;
  /** For percent_of_revenue. */
  pct: number;
  startMonth: string;
  growthPctPerYear: number;
}
export interface CapexLine { name: string; month: string; amountCents: number; usefulLifeMonths: number }
export interface EquityLine { month: string; amountCents: number }
export interface LoanLine { name: string; month: string; principalCents: number; annualRatePct: number; termMonths: number }

export interface ProFormaAssumptions {
  startMonth: string;
  years: Horizon;
  currency: string;
  opening: {
    cashCents: number;
    receivablesCents: number;
    inventoryCents: number;
    fixedAssetsCents: number;
    /** Over how many months the opening fixed assets are written down. */
    fixedAssetsLifeMonths: number;
    payablesCents: number;
    debtCents: number;
    debtAnnualRatePct: number;
    debtRemainingMonths: number;
  };
  revenue: RevenueLine[];
  staff: StaffLine[];
  expenses: ExpenseLine[];
  capex: CapexLine[];
  equity: EquityLine[];
  loans: LoanLine[];
  workingCapital: { receivableDays: number; inventoryDays: number; payableDays: number };
  taxRatePct: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function section(v: unknown, label: string): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw new VentureError(`${label} must be an object`);
  return v;
}

function list(v: unknown, label: string): Record<string, unknown>[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new VentureError(`${label} must be a list`);
  if (v.length > MAX_LINES) throw new VentureError(`${label} can have at most ${MAX_LINES} lines`);
  return v.map((x, i) => {
    if (!isObj(x)) throw new VentureError(`${label} line ${i + 1} must be an object`);
    return x;
  });
}

function num(v: unknown, label: string, min: number, max: number, fallback?: number): number {
  if ((v === undefined || v === null || v === '') && fallback !== undefined) return fallback;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new VentureError(`${label} must be a number`);
  if (n < min || n > max) throw new VentureError(`${label} must be between ${min} and ${max}`);
  return n;
}

const whole = (v: unknown, label: string, min: number, max: number, fallback?: number): number => {
  const n = num(v, label, min, max, fallback);
  if (!Number.isInteger(n)) throw new VentureError(`${label} must be a whole number`);
  return n;
};

/** An amount of money in the currency's units, as whole cents. At most two decimals. */
function money(v: unknown, label: string, fallback?: number, allowNegative = false): number {
  const n = num(v, label, allowNegative ? -MAX_MONEY_CENTS / 100 : 0, MAX_MONEY_CENTS / 100, fallback);
  const cents = Math.round(n * 100);
  if (Math.abs(cents - n * 100) > 1e-6) throw new VentureError(`${label} can have at most two decimals`);
  return cents;
}

function month(v: unknown, label: string, fallback?: string): string {
  if ((v === undefined || v === null || v === '') && fallback !== undefined) return fallback;
  if (typeof v !== 'string' || !MONTH.test(v)) throw new VentureError(`${label} must be a month written YYYY-MM`);
  return v;
}

const name = (v: unknown, label: string): string => {
  const text = words(v, label, 80);
  if (text === '') throw new VentureError(`${label} needs a name`);
  return text;
};

/** Months from `from` to `to` (both YYYY-MM); negative when `to` is earlier. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/** The month `n` months after `from`. */
export function addMonths(from: string, n: number): string {
  const [y, m] = from.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** The assumptions to store, or a VentureError saying what is wrong. */
export function cleanAssumptions(input: unknown): ProFormaAssumptions {
  if (!isObj(input)) throw new VentureError('The assumptions must be an object');
  const startMonth = month(input['startMonth'], 'The first month');
  const years = whole(input['years'], 'The number of years', 3, 5, 3);
  if (!(HORIZONS as readonly number[]).includes(years)) throw new VentureError('A pro forma runs for 3 or 5 years');
  const currency = typeof input['currency'] === 'string' && /^[A-Z]{3}$/.test(input['currency']) ? input['currency'] : 'USD';
  const lastMonth = addMonths(startMonth, years * 12 - 1);
  const within = (m: string, label: string): string => {
    if (monthsBetween(startMonth, m) < 0 || monthsBetween(m, lastMonth) < 0) throw new VentureError(`${label} must fall within the pro forma (${startMonth} to ${lastMonth})`);
    return m;
  };

  const o = section(input['opening'], 'The opening balance sheet');
  // A life or a term matters only when there is something to write off or repay (the engine skips both at zero), so with
  // no fixed assets or no debt a 0 there takes the default instead of being refused.
  const ifAny = (amount: unknown, v: unknown): unknown => (Number(amount ?? 0) === 0 && Number(v) === 0 ? undefined : v);
  const opening = {
    cashCents: money(o['cash'], 'Opening cash', 0, true),
    receivablesCents: money(o['receivables'], 'Opening receivables', 0),
    inventoryCents: money(o['inventory'], 'Opening inventory', 0),
    fixedAssetsCents: money(o['fixedAssets'], 'Opening fixed assets', 0),
    fixedAssetsLifeMonths: whole(ifAny(o['fixedAssets'], o['fixedAssetsLifeMonths']), 'The life of the opening fixed assets', 1, 600, 60),
    payablesCents: money(o['payables'], 'Opening payables', 0),
    debtCents: money(o['debt'], 'Opening debt', 0),
    debtAnnualRatePct: num(o['debtAnnualRatePct'], 'The opening debt\'s interest rate', 0, 100, 0),
    debtRemainingMonths: whole(ifAny(o['debt'], o['debtRemainingMonths']), 'The months left on the opening debt', 1, 600, 60),
  };

  const revenue = list(input['revenue'], 'Revenue').map((r, i): RevenueLine => ({
    name: name(r['name'], `Revenue line ${i + 1}`),
    startMonth: within(month(r['startMonth'], `Revenue line ${i + 1}'s first month`, startMonth), `Revenue line ${i + 1}'s first month`),
    unitsPerMonth: num(r['unitsPerMonth'], `Revenue line ${i + 1}'s units a month`, 0, 1e9),
    unitPriceCents: money(r['unitPrice'], `Revenue line ${i + 1}'s price`),
    unitGrowthPctPerMonth: num(r['unitGrowthPctPerMonth'], `Revenue line ${i + 1}'s monthly growth`, -100, 100, 0),
    priceGrowthPctPerYear: num(r['priceGrowthPctPerYear'], `Revenue line ${i + 1}'s yearly price rise`, -100, 100, 0),
    cogsPct: num(r['cogsPct'], `Revenue line ${i + 1}'s direct cost`, 0, 100, 0),
  }));
  const staff = list(input['staff'], 'Staff').map((s, i): StaffLine => {
    const start = within(month(s['startMonth'], `Staff line ${i + 1}'s first month`, startMonth), `Staff line ${i + 1}'s first month`);
    const end = s['endMonth'] === undefined || s['endMonth'] === null || s['endMonth'] === '' ? null : month(s['endMonth'], `Staff line ${i + 1}'s last month`);
    if (end !== null && monthsBetween(start, end) < 0) throw new VentureError(`Staff line ${i + 1} ends before it starts`);
    return {
      role: name(s['role'], `Staff line ${i + 1}`),
      count: num(s['count'], `Staff line ${i + 1}'s headcount`, 0, 100_000),
      monthlySalaryCents: money(s['monthlySalary'], `Staff line ${i + 1}'s monthly salary`),
      startMonth: start, endMonth: end,
      burdenPct: num(s['burdenPct'], `Staff line ${i + 1}'s benefits and payroll taxes`, 0, 200, 0),
    };
  });
  const expenses = list(input['expenses'], 'Expenses').map((e, i): ExpenseLine => {
    const kind = e['kind'] ?? 'fixed';
    if (kind !== 'fixed' && kind !== 'percent_of_revenue') throw new VentureError(`Expense line ${i + 1}'s kind must be fixed or percent_of_revenue`);
    return {
      name: name(e['name'], `Expense line ${i + 1}`), kind,
      monthlyCents: kind === 'fixed' ? money(e['monthlyAmount'], `Expense line ${i + 1}'s monthly amount`) : 0,
      pct: kind === 'percent_of_revenue' ? num(e['pct'], `Expense line ${i + 1}'s percent of revenue`, 0, 100) : 0,
      startMonth: within(month(e['startMonth'], `Expense line ${i + 1}'s first month`, startMonth), `Expense line ${i + 1}'s first month`),
      growthPctPerYear: num(e['growthPctPerYear'], `Expense line ${i + 1}'s yearly rise`, -100, 100, 0),
    };
  });
  const capex = list(input['capex'], 'Purchases of equipment and property').map((c, i): CapexLine => ({
    name: name(c['name'], `Purchase ${i + 1}`),
    month: within(month(c['month'], `Purchase ${i + 1}'s month`), `Purchase ${i + 1}'s month`),
    amountCents: money(c['amount'], `Purchase ${i + 1}'s amount`),
    usefulLifeMonths: whole(c['usefulLifeMonths'], `Purchase ${i + 1}'s useful life in months`, 1, 600, 60),
  }));
  const equity = list(input['equity'], 'Owner investment').map((q, i): EquityLine => ({
    month: within(month(q['month'], `Investment ${i + 1}'s month`), `Investment ${i + 1}'s month`),
    amountCents: money(q['amount'], `Investment ${i + 1}'s amount`),
  }));
  const loans = list(input['loans'], 'Loans').map((l, i): LoanLine => ({
    name: name(l['name'], `Loan ${i + 1}`),
    month: within(month(l['month'], `Loan ${i + 1}'s month`), `Loan ${i + 1}'s month`),
    principalCents: money(l['principal'], `Loan ${i + 1}'s amount`),
    annualRatePct: num(l['annualRatePct'], `Loan ${i + 1}'s interest rate`, 0, 100, 0),
    termMonths: whole(l['termMonths'], `Loan ${i + 1}'s term in months`, 1, 600),
  }));
  const w = section(input['workingCapital'], 'Working capital');
  const workingCapital = {
    receivableDays: num(w['receivableDays'], 'Days customers take to pay', 0, 365, 0),
    inventoryDays: num(w['inventoryDays'], 'Days of stock held', 0, 365, 0),
    payableDays: num(w['payableDays'], 'Days taken to pay suppliers', 0, 365, 0),
  };
  const taxRatePct = num(input['taxRatePct'], 'The tax rate', 0, 100, 0);
  return { startMonth, years: years as Horizon, currency, opening, revenue, staff, expenses, capex, equity, loans, workingCapital, taxRatePct };
}

/** The assumptions back in the form's units (currency, not cents), so what was saved reads back the same. */
export function assumptionsForForm(a: ProFormaAssumptions): Record<string, unknown> {
  const units = (c: number) => c / 100;
  return {
    startMonth: a.startMonth, years: a.years, currency: a.currency, taxRatePct: a.taxRatePct, workingCapital: a.workingCapital,
    opening: {
      cash: units(a.opening.cashCents), receivables: units(a.opening.receivablesCents), inventory: units(a.opening.inventoryCents),
      fixedAssets: units(a.opening.fixedAssetsCents), fixedAssetsLifeMonths: a.opening.fixedAssetsLifeMonths, payables: units(a.opening.payablesCents),
      debt: units(a.opening.debtCents), debtAnnualRatePct: a.opening.debtAnnualRatePct, debtRemainingMonths: a.opening.debtRemainingMonths,
    },
    revenue: a.revenue.map(r => ({ name: r.name, startMonth: r.startMonth, unitsPerMonth: r.unitsPerMonth, unitPrice: units(r.unitPriceCents), unitGrowthPctPerMonth: r.unitGrowthPctPerMonth, priceGrowthPctPerYear: r.priceGrowthPctPerYear, cogsPct: r.cogsPct })),
    staff: a.staff.map(s => ({ role: s.role, count: s.count, monthlySalary: units(s.monthlySalaryCents), startMonth: s.startMonth, endMonth: s.endMonth, burdenPct: s.burdenPct })),
    expenses: a.expenses.map(e => ({ name: e.name, kind: e.kind, monthlyAmount: units(e.monthlyCents), pct: e.pct, startMonth: e.startMonth, growthPctPerYear: e.growthPctPerYear })),
    capex: a.capex.map(c => ({ name: c.name, month: c.month, amount: units(c.amountCents), usefulLifeMonths: c.usefulLifeMonths })),
    equity: a.equity.map(q => ({ month: q.month, amount: units(q.amountCents) })),
    loans: a.loans.map(l => ({ name: l.name, month: l.month, principal: units(l.principalCents), annualRatePct: l.annualRatePct, termMonths: l.termMonths })),
  };
}
