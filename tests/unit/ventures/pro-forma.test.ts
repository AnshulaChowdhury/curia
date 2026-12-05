// The pro forma engine (ADR-099): figures a person can check by hand, every balance sheet balancing to the cent whatever
// the assumptions, loans and equipment written off exactly, losses carried against later tax, and the calibration check.
import { describe, it, expect } from 'vitest';
import { addMonths, assumptionsForForm, cleanAssumptions, monthsBetween } from '../../../src/ventures/pro-forma/assumptions.js';
import { buildStatements, payment } from '../../../src/ventures/pro-forma/engine.js';
import { calibrate, cleanTargets } from '../../../src/ventures/pro-forma/calibration.js';
import { VentureError } from '../../../src/ventures/venture-error.js';

const base = { startMonth: '2027-01', years: 3 };

describe('cleanAssumptions', () => {
  it('keeps money as whole cents and fills sensible defaults', () => {
    const a = cleanAssumptions({ ...base, opening: { cash: 10000.5 }, revenue: [{ name: 'Coffee', unitsPerMonth: 100, unitPrice: 4.25 }] });
    expect(a.opening.cashCents).toBe(1000050);
    expect(a.revenue[0]).toMatchObject({ unitPriceCents: 425, startMonth: '2027-01', cogsPct: 0, unitGrowthPctPerMonth: 0 });
    expect(a.currency).toBe('USD');
    expect(a.opening.fixedAssetsLifeMonths).toBe(60);
  });
  it('refuses what is out of range or outside the pro forma, saying what', () => {
    expect(() => cleanAssumptions({ ...base, years: 4 })).toThrow(/3 or 5 years/);
    expect(() => cleanAssumptions({ startMonth: '2027-13' })).toThrow(/YYYY-MM/);
    expect(() => cleanAssumptions({ ...base, revenue: [{ name: 'x', unitsPerMonth: 1, unitPrice: 1.234 }] })).toThrow(/two decimals/);
    expect(() => cleanAssumptions({ ...base, revenue: [{ name: 'x', unitsPerMonth: 1, unitPrice: 1, startMonth: '2031-01' }] })).toThrow(/within the pro forma \(2027-01 to 2029-12\)/);
    expect(() => cleanAssumptions({ ...base, staff: [{ role: 'Barista', count: 1, monthlySalary: 1, startMonth: '2027-06', endMonth: '2027-02' }] })).toThrow(/ends before it starts/);
    expect(() => cleanAssumptions({ ...base, expenses: [{ name: 'Rent', kind: 'weekly' }] })).toThrow(/fixed or percent_of_revenue/);
    expect(() => cleanAssumptions({ ...base, revenue: [{ unitsPerMonth: 1, unitPrice: 1 }] })).toThrow(/needs a name/);
    expect(() => cleanAssumptions({ ...base, taxRatePct: 150 })).toThrow(VentureError);
  });
  it('takes a 0 life or term as the default when there are no fixed assets or no debt, and refuses it otherwise', () => {
    const none = cleanAssumptions({ ...base, opening: { debt: 0, debtRemainingMonths: 0, fixedAssets: 0, fixedAssetsLifeMonths: 0 } });
    expect(none.opening).toMatchObject({ debtCents: 0, debtRemainingMonths: 60, fixedAssetsCents: 0, fixedAssetsLifeMonths: 60 });
    expect(cleanAssumptions({ ...base, opening: { debtRemainingMonths: 0 } }).opening.debtRemainingMonths).toBe(60);
    expect(() => cleanAssumptions({ ...base, opening: { debt: 5000, debtRemainingMonths: 0 } })).toThrow(/months left on the opening debt/);
    expect(() => cleanAssumptions({ ...base, opening: { fixedAssets: 5000, fixedAssetsLifeMonths: 0 } })).toThrow(/life of the opening fixed assets/);
  });
  it('reads back in the form\'s units exactly as written', () => {
    const input = { ...base, opening: { cash: 2500.75, debt: 10000, debtAnnualRatePct: 6, debtRemainingMonths: 24 }, revenue: [{ name: 'Beans', unitsPerMonth: 10, unitPrice: 19.99, cogsPct: 35 }] };
    expect(cleanAssumptions(assumptionsForForm(cleanAssumptions(input)))).toEqual(cleanAssumptions(input));
  });
  it('counts months across years', () => {
    expect(monthsBetween('2027-11', '2028-02')).toBe(3);
    expect(addMonths('2027-11', 3)).toBe('2028-02');
    expect(addMonths('2027-01', 35)).toBe('2029-12');
  });
});

describe('buildStatements', () => {
  it('works out a first month a person can check by hand', () => {
    const s = buildStatements(cleanAssumptions({
      ...base, opening: { cash: 50000 },
      revenue: [{ name: 'Coffee', unitsPerMonth: 1000, unitPrice: 5, cogsPct: 40 }],
      staff: [{ role: 'Barista', count: 2, monthlySalary: 4000, burdenPct: 20 }],
      expenses: [{ name: 'Rent', kind: 'fixed', monthlyAmount: 3000 }, { name: 'Card fees', kind: 'percent_of_revenue', pct: 2 }],
      workingCapital: { receivableDays: 0, inventoryDays: 0, payableDays: 0 },
      taxRatePct: 25,
    }));
    const m = s.months[0]!;
    expect(m).toMatchObject({
      period: '2027-01', revenue: 500000, cogs: 200000, grossProfit: 300000, payroll: 960000, expenses: 310000,
      ebitda: -970000, depreciation: 0, interest: 0, pretax: -970000, tax: 0, netIncome: -970000,
      operating: -970000, cashStart: 5000000, cashEnd: 4030000, cash: 4030000, equity: 4030000,
    });
    expect(s.years).toHaveLength(3);
    expect(s.months).toHaveLength(36);
    expect(s.checks.balanced).toBe(true);
  });

  it('grows units each month and prices each year from when a line starts', () => {
    const s = buildStatements(cleanAssumptions({ ...base, revenue: [{ name: 'Subs', unitsPerMonth: 100, unitPrice: 10, unitGrowthPctPerMonth: 10, priceGrowthPctPerYear: 50, startMonth: '2027-03' }] }));
    expect(s.months.slice(0, 4).map(r => r.revenue)).toEqual([0, 0, 100000, 110000]);
    expect(s.months[14]!.revenue).toBe(Math.round(100 * 1.1 ** 12 * 1500)); // 2028-03: a year on, the price is up half
  });

  it('carries losses forward against later tax', () => {
    const s = buildStatements(cleanAssumptions({
      ...base, taxRatePct: 20,
      revenue: [{ name: 'Big order', unitsPerMonth: 1, unitPrice: 10000, startMonth: '2027-02' }],
      expenses: [{ name: 'Setup', kind: 'fixed', monthlyAmount: 4000, startMonth: '2027-01' }],
    }));
    // Jan loses 4,000; Feb makes 10,000 - 4,000 = 6,000, of which 4,000 is offset: tax on 2,000 at 20%.
    expect(s.months[0]!.tax).toBe(0);
    expect(s.months[1]!.pretax).toBe(600000);
    expect(s.months[1]!.tax).toBe(40000);
    expect(s.months[2]!.tax).toBe(120000);
  });

  it('pays a loan off exactly over its term, interest first, starting the month after it is drawn', () => {
    const s = buildStatements(cleanAssumptions({ ...base, loans: [{ name: 'Bank', month: '2027-01', principal: 100000, annualRatePct: 6, termMonths: 24 }] }));
    expect(s.months[0]).toMatchObject({ loansIn: 10000000, loansRepaid: 0, interest: 0, debt: 10000000 });
    expect(s.months[1]!.interest).toBe(50000); // 0.5% of 100,000
    const repaid = -s.months.reduce((t, r) => t + r.loansRepaid, 0);
    expect(repaid).toBe(10000000);
    expect(s.months[24]!.debt).toBe(0);
    expect(s.months[25]!.loansRepaid).toBe(0);
    expect(payment(10000000, 0.005, 24)).toBe(443206);
  });

  it('writes equipment off in equal months from when it is bought, to the cent', () => {
    const s = buildStatements(cleanAssumptions({ ...base, opening: { cash: 100000 }, capex: [{ name: 'Espresso machine', month: '2027-04', amount: 10000, usefulLifeMonths: 7 }] }));
    expect(s.months[2]!.depreciation).toBe(0);
    expect(s.months[3]).toMatchObject({ capex: -1000000, investing: -1000000, depreciation: 142857 });
    expect(s.months.reduce((t, r) => t + r.depreciation, 0)).toBe(1000000);
    expect(s.months[9]!.fixedAssets).toBe(0);
  });

  it('ties up cash in what customers owe and stock, and frees it by what is owed to suppliers', () => {
    const s = buildStatements(cleanAssumptions({
      ...base, revenue: [{ name: 'Wholesale', unitsPerMonth: 100, unitPrice: 30, cogsPct: 50 }],
      workingCapital: { receivableDays: 30, inventoryDays: 15, payableDays: 30 },
    }));
    expect(s.months[0]).toMatchObject({ receivables: 300000, inventory: 75000, payables: 150000, changeReceivables: -300000, changeInventory: -75000, changePayables: 150000 });
    expect(s.months[1]!.changeReceivables).toBe(0);
  });

  it('balances every month to the cent, whatever the assumptions', () => {
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const pick = (lo: number, hi: number, dp = 0) => Math.round((lo + rand() * (hi - lo)) * 10 ** dp) / 10 ** dp;
    for (let run = 0; run < 200; run += 1) {
      const years = rand() < 0.5 ? 3 : 5;
      const month = () => addMonths('2027-01', Math.floor(rand() * years * 12));
      const s = buildStatements(cleanAssumptions({
        startMonth: '2027-01', years, taxRatePct: pick(0, 40, 1),
        opening: { cash: pick(-5000, 200000, 2), receivables: pick(0, 20000, 2), inventory: pick(0, 15000, 2), fixedAssets: pick(0, 80000, 2), fixedAssetsLifeMonths: pick(1, 120), payables: pick(0, 10000, 2), debt: pick(0, 60000, 2), debtAnnualRatePct: pick(0, 15, 2), debtRemainingMonths: pick(1, 84) },
        revenue: Array.from({ length: pick(0, 4) }, (_, i) => ({ name: `R${i}`, startMonth: month(), unitsPerMonth: pick(0, 5000, 1), unitPrice: pick(0, 500, 2), unitGrowthPctPerMonth: pick(-5, 10, 2), priceGrowthPctPerYear: pick(-10, 20, 1), cogsPct: pick(0, 90, 1) })),
        staff: Array.from({ length: pick(0, 4) }, (_, i) => ({ role: `S${i}`, count: pick(0, 12, 1), monthlySalary: pick(1000, 12000, 2), startMonth: month(), burdenPct: pick(0, 40, 1) })),
        expenses: Array.from({ length: pick(0, 4) }, (_, i) => (rand() < 0.5 ? { name: `E${i}`, kind: 'fixed', monthlyAmount: pick(0, 9000, 2), startMonth: month(), growthPctPerYear: pick(-5, 15, 1) } : { name: `P${i}`, kind: 'percent_of_revenue', pct: pick(0, 30, 2), startMonth: month() })),
        capex: Array.from({ length: pick(0, 3) }, (_, i) => ({ name: `C${i}`, month: month(), amount: pick(0, 90000, 2), usefulLifeMonths: pick(1, 120) })),
        equity: Array.from({ length: pick(0, 2) }, () => ({ month: month(), amount: pick(0, 100000, 2) })),
        loans: Array.from({ length: pick(0, 2) }, (_, i) => ({ name: `L${i}`, month: month(), principal: pick(0, 150000, 2), annualRatePct: pick(0, 18, 2), termMonths: pick(1, 120) })),
        workingCapital: { receivableDays: pick(0, 90, 1), inventoryDays: pick(0, 90, 1), payableDays: pick(0, 90, 1) },
      }));
      expect(s.checks.largestGapCents, `run ${run}`).toBe(0);
      for (const r of [...s.months, ...s.years]) {
        expect(r.grossProfit).toBe(r.revenue - r.cogs);
        expect(r.netIncome).toBe(r.pretax - r.tax);
        expect(r.cashEnd - r.cashStart).toBe(r.netCash);
        expect(r.netCash).toBe(r.operating + r.investing + r.financing);
      }
      const last = s.years[s.years.length - 1]!;
      expect(last.cash).toBe(s.months[s.months.length - 1]!.cash);
    }
  });

  it('finds the month cash runs lowest and when it first goes below zero', () => {
    const s = buildStatements(cleanAssumptions({ ...base, opening: { cash: 2500 }, expenses: [{ name: 'Rent', kind: 'fixed', monthlyAmount: 1000 }], revenue: [{ name: 'Late', unitsPerMonth: 1, unitPrice: 5000, startMonth: '2027-06' }] }));
    expect(s.checks.firstNegativeCash).toBe('2027-03');
    expect(s.checks.lowestCash).toEqual({ period: '2027-05', cents: -250000 });
  });
});

describe('calibration', () => {
  const statements = buildStatements(cleanAssumptions({ ...base, revenue: [{ name: 'Coffee', unitsPerMonth: 1000, unitPrice: 200 }] })); // 2,400,000 a year
  it('compares each target with the model\'s figure for that year, within the tolerance', () => {
    const targets = cleanTargets([
      { metric: 'revenue', year: 1, value: 2400000, source: 'pro-forma.xlsx P&L!C5' },
      { metric: 'revenue', year: 2, value: 2380000, source: 'pro-forma.xlsx P&L!D5' },
      { metric: 'revenue', year: 3, value: 2000000, source: 'pro-forma.xlsx P&L!E5' },
    ], 3);
    const c = calibrate(statements, targets);
    expect(c.results.map(r => [r.year, r.matches, r.diffPct])).toEqual([[1, true, 0], [2, true, 0.84], [3, false, 20]]);
    expect(c).toMatchObject({ tolerancePct: 2, matched: 2, off: 1 });
  });
  it('treats a zero target as matching only a model within a unit of zero', () => {
    const c = calibrate(statements, cleanTargets([{ metric: 'debt', year: 1, value: 0, source: 'BS!C9' }], 3));
    expect(c.results[0]).toMatchObject({ matches: true, diffPct: null, modelCents: 0 });
  });
  it('refuses a target without its source, for a year the pro forma lacks, or given twice', () => {
    expect(() => cleanTargets([{ metric: 'revenue', year: 1, value: 1 }], 3)).toThrow(/needs its source/);
    expect(() => cleanTargets([{ metric: 'revenue', year: 4, value: 1, source: 's' }], 3)).toThrow(/year must be 1 to 3/);
    expect(() => cleanTargets([{ metric: 'profit', year: 1, value: 1, source: 's' }], 3)).toThrow(/metric must be one of/);
    expect(() => cleanTargets([{ metric: 'cash', year: 1, value: 1, source: 's' }, { metric: 'cash', year: 1, value: 2, source: 't' }], 3)).toThrow(/given twice/);
  });
});
