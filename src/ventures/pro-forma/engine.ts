// engine.ts — a business's three statements worked out from its assumptions (ADR-099): profit and loss, cash flow and
// balance sheet, month by month and year by year. Pure and exact: everything is whole cents, each line is rounded once,
// and cash is derived from every movement, so the balance sheet balances to the cent every month by construction (a
// check confirms it). Simplifications, all stated on the page: tax is paid in the month it is due, with losses carried
// forward; payroll is paid in the month; suppliers are owed for direct costs and expenses, not payroll; equipment is
// written down in equal monthly amounts from the month it is bought; a loan's first payment falls the month after it
// is drawn, the opening debt's in the first month.

import { addMonths, monthsBetween, type ProFormaAssumptions } from './assumptions.js';

export interface PeriodLines {
  /** YYYY-MM for a month, "Year N" for a year. */
  period: string;
  // Profit and loss
  revenue: number; cogs: number; grossProfit: number; payroll: number; expenses: number; ebitda: number;
  depreciation: number; ebit: number; interest: number; pretax: number; tax: number; netIncome: number;
  // Cash flow
  changeReceivables: number; changeInventory: number; changePayables: number; operating: number;
  capex: number; investing: number; equityIn: number; loansIn: number; loansRepaid: number; financing: number;
  netCash: number; cashStart: number; cashEnd: number;
  // Balance sheet, at the end of the period
  cash: number; receivables: number; inventory: number; fixedAssets: number; totalAssets: number;
  payables: number; debt: number; totalLiabilities: number; equity: number; totalLiabilitiesAndEquity: number;
}

export interface Statements {
  currency: string;
  months: PeriodLines[];
  years: PeriodLines[];
  /** The opening balance sheet, equity being what the assets leave after what is owed. */
  opening: Pick<PeriodLines, 'cash' | 'receivables' | 'inventory' | 'fixedAssets' | 'totalAssets' | 'payables' | 'debt' | 'totalLiabilities' | 'equity' | 'totalLiabilitiesAndEquity'>;
  checks: {
    /** Every month's balance sheet balances. */
    balanced: boolean;
    /** The largest gap between assets and liabilities plus equity in any month, in cents (0 when balanced). */
    largestGapCents: number;
    /** The month cash is lowest, and how low. */
    lowestCash: { period: string; cents: number };
    /** The first month cash falls below zero, if it does. */
    firstNegativeCash: string | null;
  };
}

const round = (n: number): number => Math.round(n);
const pct = (n: number): number => n / 100;
/** The negative of an amount, never -0: a statement should read 0.00, not -0.00. */
const neg = (n: number): number => (n === 0 ? 0 : -n);

interface Debt { balance: number; rate: number; payment: number; paymentsLeft: number; firstPaymentIndex: number }

/** The level monthly payment that clears `principal` over `n` months at a monthly rate `r`, in cents. */
export function payment(principal: number, r: number, n: number): number {
  if (n <= 0) return principal;
  if (r === 0) return round(principal / n);
  return round((principal * r) / (1 - (1 + r) ** -n));
}

/** Straight-line write-down of one asset: equal monthly amounts, the last one taking what rounding left. */
interface Asset { remaining: number; perMonth: number; monthsLeft: number; fromIndex: number }

export function buildStatements(a: ProFormaAssumptions): Statements {
  const total = a.years * 12;
  const o = a.opening;
  const openingAssets = o.cashCents + o.receivablesCents + o.inventoryCents + o.fixedAssetsCents;
  const openingLiabilities = o.payablesCents + o.debtCents;
  const opening = {
    cash: o.cashCents, receivables: o.receivablesCents, inventory: o.inventoryCents, fixedAssets: o.fixedAssetsCents, totalAssets: openingAssets,
    payables: o.payablesCents, debt: o.debtCents, totalLiabilities: openingLiabilities, equity: openingAssets - openingLiabilities,
    totalLiabilitiesAndEquity: openingAssets,
  };

  const debts: Debt[] = [];
  if (o.debtCents > 0) {
    const r = pct(o.debtAnnualRatePct) / 12;
    debts.push({ balance: o.debtCents, rate: r, payment: payment(o.debtCents, r, o.debtRemainingMonths), paymentsLeft: o.debtRemainingMonths, firstPaymentIndex: 0 });
  }
  const assets: Asset[] = [];
  if (o.fixedAssetsCents > 0) assets.push({ remaining: o.fixedAssetsCents, perMonth: round(o.fixedAssetsCents / o.fixedAssetsLifeMonths), monthsLeft: o.fixedAssetsLifeMonths, fromIndex: 0 });

  let lossPool = 0;
  let prev = { cash: opening.cash, receivables: opening.receivables, inventory: opening.inventory, fixedAssets: opening.fixedAssets, payables: opening.payables, equity: opening.equity };
  const months: PeriodLines[] = [];

  for (let i = 0; i < total; i += 1) {
    const m = addMonths(a.startMonth, i);
    // Profit and loss
    let revenue = 0;
    let cogs = 0;
    for (const line of a.revenue) {
      const k = monthsBetween(line.startMonth, m);
      if (k < 0) continue;
      const units = line.unitsPerMonth * (1 + pct(line.unitGrowthPctPerMonth)) ** k;
      const price = line.unitPriceCents * (1 + pct(line.priceGrowthPctPerYear)) ** Math.floor(k / 12);
      const sales = round(units * price);
      revenue += sales;
      cogs += round(sales * pct(line.cogsPct));
    }
    let payroll = 0;
    for (const s of a.staff) {
      if (monthsBetween(s.startMonth, m) < 0 || (s.endMonth !== null && monthsBetween(m, s.endMonth) < 0)) continue;
      payroll += round(s.count * s.monthlySalaryCents * (1 + pct(s.burdenPct)));
    }
    let expenses = 0;
    for (const e of a.expenses) {
      const k = monthsBetween(e.startMonth, m);
      if (k < 0) continue;
      expenses += e.kind === 'fixed'
        ? round(e.monthlyCents * (1 + pct(e.growthPctPerYear)) ** Math.floor(k / 12))
        : round(revenue * pct(e.pct));
    }
    const grossProfit = revenue - cogs;
    const ebitda = grossProfit - payroll - expenses;

    // Purchases this month, and what every asset is written down by.
    let capex = 0;
    for (const c of a.capex) {
      if (c.month !== m) continue;
      capex += c.amountCents;
      assets.push({ remaining: c.amountCents, perMonth: round(c.amountCents / c.usefulLifeMonths), monthsLeft: c.usefulLifeMonths, fromIndex: i });
    }
    let depreciation = 0;
    for (const asset of assets) {
      if (asset.fromIndex > i || asset.monthsLeft <= 0) continue;
      const amount = asset.monthsLeft === 1 ? asset.remaining : Math.min(asset.perMonth, asset.remaining);
      asset.remaining -= amount;
      asset.monthsLeft -= 1;
      depreciation += amount;
    }

    // Loans: interest on what is owed, then the rest of the payment pays it down.
    let interest = 0;
    let loansRepaid = 0;
    for (const d of debts) {
      if (d.firstPaymentIndex > i || d.paymentsLeft <= 0 || d.balance <= 0) continue;
      const owed = round(d.balance * d.rate);
      const principal = d.paymentsLeft === 1 ? d.balance : Math.min(d.balance, Math.max(0, d.payment - owed));
      interest += owed;
      loansRepaid += principal;
      d.balance -= principal;
      d.paymentsLeft -= 1;
    }
    let loansIn = 0;
    for (const l of a.loans) {
      if (l.month !== m) continue;
      loansIn += l.principalCents;
      const r = pct(l.annualRatePct) / 12;
      debts.push({ balance: l.principalCents, rate: r, payment: payment(l.principalCents, r, l.termMonths), paymentsLeft: l.termMonths, firstPaymentIndex: i + 1 });
    }
    const ebit = ebitda - depreciation;
    const pretax = ebit - interest;
    let tax = 0;
    if (pretax <= 0) {
      lossPool += -pretax;
    } else {
      const used = Math.min(lossPool, pretax);
      lossPool -= used;
      tax = round((pretax - used) * pct(a.taxRatePct));
    }
    const netIncome = pretax - tax;

    // Balance sheet movements
    const receivables = round(revenue * a.workingCapital.receivableDays / 30);
    const inventory = round(cogs * a.workingCapital.inventoryDays / 30);
    const payables = round((cogs + expenses) * a.workingCapital.payableDays / 30);
    const changeReceivables = neg(receivables - prev.receivables);
    const changeInventory = neg(inventory - prev.inventory);
    const changePayables = payables - prev.payables;
    const operating = netIncome + depreciation + changeReceivables + changeInventory + changePayables;
    const investing = neg(capex);
    const equityIn = a.equity.filter(q => q.month === m).reduce((s, q) => s + q.amountCents, 0);
    const financing = equityIn + loansIn - loansRepaid;
    const netCash = operating + investing + financing;
    const cash = prev.cash + netCash;
    const fixedAssets = prev.fixedAssets + capex - depreciation;
    const debt = debts.reduce((s, d) => s + d.balance, 0);
    const equity = prev.equity + equityIn + netIncome;
    const totalAssets = cash + receivables + inventory + fixedAssets;
    const totalLiabilities = payables + debt;

    months.push({
      period: m, revenue, cogs, grossProfit, payroll, expenses, ebitda, depreciation, ebit, interest, pretax, tax, netIncome,
      changeReceivables, changeInventory, changePayables, operating, capex: neg(capex), investing, equityIn, loansIn, loansRepaid: neg(loansRepaid), financing,
      netCash, cashStart: prev.cash, cashEnd: cash,
      cash, receivables, inventory, fixedAssets, totalAssets, payables, debt, totalLiabilities, equity, totalLiabilitiesAndEquity: totalLiabilities + equity,
    });
    prev = { cash, receivables, inventory, fixedAssets, payables, equity };
  }

  const years: PeriodLines[] = [];
  for (let y = 0; y < a.years; y += 1) {
    const slice = months.slice(y * 12, y * 12 + 12);
    const last = slice[slice.length - 1]!;
    const sum = (k: keyof PeriodLines) => slice.reduce((s, r) => s + (r[k] as number), 0);
    years.push({
      period: `Year ${y + 1}`,
      revenue: sum('revenue'), cogs: sum('cogs'), grossProfit: sum('grossProfit'), payroll: sum('payroll'), expenses: sum('expenses'), ebitda: sum('ebitda'),
      depreciation: sum('depreciation'), ebit: sum('ebit'), interest: sum('interest'), pretax: sum('pretax'), tax: sum('tax'), netIncome: sum('netIncome'),
      changeReceivables: sum('changeReceivables'), changeInventory: sum('changeInventory'), changePayables: sum('changePayables'), operating: sum('operating'),
      capex: sum('capex'), investing: sum('investing'), equityIn: sum('equityIn'), loansIn: sum('loansIn'), loansRepaid: sum('loansRepaid'), financing: sum('financing'),
      netCash: sum('netCash'), cashStart: slice[0]!.cashStart, cashEnd: last.cashEnd,
      cash: last.cash, receivables: last.receivables, inventory: last.inventory, fixedAssets: last.fixedAssets, totalAssets: last.totalAssets,
      payables: last.payables, debt: last.debt, totalLiabilities: last.totalLiabilities, equity: last.equity, totalLiabilitiesAndEquity: last.totalLiabilitiesAndEquity,
    });
  }

  const gaps = months.map(r => Math.abs(r.totalAssets - r.totalLiabilitiesAndEquity));
  const largestGapCents = gaps.length ? Math.max(...gaps) : 0;
  const lowest = months.reduce((lo, r) => (r.cash < lo.cents ? { period: r.period, cents: r.cash } : lo), { period: months[0]?.period ?? a.startMonth, cents: months[0]?.cash ?? opening.cash });
  return {
    currency: a.currency, months, years, opening,
    checks: { balanced: largestGapCents === 0, largestGapCents, lowestCash: lowest, firstNegativeCash: months.find(r => r.cash < 0)?.period ?? null },
  };
}
