// One business's pro forma (ADR-099): the assumptions, and the profit and loss, cash flow and balance sheet worked out
// from them on the server. A draft is written and adopted like the vision. An uploaded pro forma is read in chat by the
// Project Manager, which proposes assumptions with the spreadsheet's totals as targets; the server checks the model
// against them and this page shows how close it comes. Businesses only: a personal project has no Pro forma tab.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { METRIC_LABEL, blankAssumptions, proFormaClient, type Assumptions, type PeriodLines, type ProFormaClient, type ProFormaVersion, type ProFormaView, type Statements, type VentureLoad } from './pro-forma-data.js';
import type { VentureNode } from './venture-data.js';
import { pathNames } from './venture-utils.js';

interface Loaded { proForma: ProFormaView; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

/** Whole units of the currency, negatives in brackets, as statements are read. */
export function money(cents: number): string {
  const units = Math.round(Math.abs(cents) / 100).toLocaleString('en-US');
  return cents < 0 ? `(${units})` : units;
}

const STATEMENTS: Array<{ title: string; lines: Array<[keyof PeriodLines, string, boolean?]> }> = [
  { title: 'Profit and loss', lines: [
    ['revenue', 'Revenue'], ['cogs', 'Direct costs'], ['grossProfit', 'Gross profit', true], ['payroll', 'Payroll'], ['expenses', 'Expenses'],
    ['ebitda', 'EBITDA', true], ['depreciation', 'Depreciation'], ['interest', 'Interest'], ['pretax', 'Profit before tax', true], ['tax', 'Tax'], ['netIncome', 'Net income', true],
  ] },
  { title: 'Cash flow', lines: [
    ['netIncome', 'Net income'], ['depreciation', 'Add back depreciation'], ['changeReceivables', 'Change in receivables'], ['changeInventory', 'Change in inventory'],
    ['changePayables', 'Change in payables'], ['operating', 'Cash from operations', true], ['investing', 'Cash from investing', true], ['equityIn', 'Owner investment'],
    ['loansIn', 'Loans drawn'], ['loansRepaid', 'Loans repaid'], ['financing', 'Cash from financing', true], ['cashEnd', 'Cash at end', true],
  ] },
  { title: 'Balance sheet', lines: [
    ['cash', 'Cash'], ['receivables', 'Receivables'], ['inventory', 'Inventory'], ['fixedAssets', 'Equipment and property'], ['totalAssets', 'Total assets', true],
    ['payables', 'Payables'], ['debt', 'Debt'], ['totalLiabilities', 'Total liabilities', true], ['equity', 'Equity'], ['totalLiabilitiesAndEquity', 'Liabilities and equity', true],
  ] },
];

function StatementTable({ title, lines, periods }: { title: string; lines: Array<[keyof PeriodLines, string, boolean?]>; periods: PeriodLines[] }) {
  return (
    <div className="pf-table-wrap">
      <table className="bud-table pf-table" aria-label={title}>
        <thead><tr><th scope="col">{title}</th>{periods.map(p => <th key={p.period} scope="col">{p.period}</th>)}</tr></thead>
        <tbody>
          {lines.map(([key, label, strong]) => (
            <tr key={key} className={strong ? 'pf-total' : undefined}>
              <th scope="row">{label}</th>
              {periods.map(p => <td key={p.period} className={(p[key] as number) < 0 ? 'pf-neg' : undefined}>{money(p[key] as number)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Checks({ s }: { s: Statements }) {
  return (
    <ul className="pf-checks">
      <li className={s.checks.balanced ? 'bud-ok' : 'bud-error'}>{s.checks.balanced ? 'The balance sheet balances every month.' : `The balance sheet is off by up to ${money(s.checks.largestGapCents)}.`}</li>
      <li className={s.checks.firstNegativeCash ? 'bud-error' : 'bud-hint'}>
        {s.checks.firstNegativeCash
          ? `Cash runs out in ${s.checks.firstNegativeCash}; it is lowest in ${s.checks.lowestCash.period} at ${money(s.checks.lowestCash.cents)}.`
          : `Cash is lowest in ${s.checks.lowestCash.period}, at ${money(s.checks.lowestCash.cents)}.`}
      </li>
    </ul>
  );
}

function CalibrationTable({ v }: { v: ProFormaVersion }) {
  const c = v.calibration;
  if (!c) return null;
  return (
    <section className="dash-card" aria-labelledby="pf-cal-h">
      <h2 id="pf-cal-h" className="dash-card-title">Checked against the uploaded pro forma</h2>
      <p className={c.off === 0 ? 'bud-ok' : 'bud-error'}>
        {c.off === 0 ? `All ${c.matched} totals match within ${c.tolerancePct}%.` : `${c.off} of ${c.results.length} totals are more than ${c.tolerancePct}% off. Adjust the assumptions, or ask the Project Manager why.`}
      </p>
      <div className="pf-table-wrap">
        <table className="bud-table pf-table" aria-label="Calibration">
          <thead><tr><th scope="col">Total</th><th scope="col">Year</th><th scope="col">Spreadsheet</th><th scope="col">Model</th><th scope="col">Difference</th><th scope="col">From</th></tr></thead>
          <tbody>
            {c.results.map(r => (
              <tr key={`${r.metric}-${r.year}`} className={r.matches ? undefined : 'pf-off'}>
                <th scope="row">{METRIC_LABEL[r.metric]}</th><td>{r.year}</td><td>{money(r.valueCents)}</td><td>{money(r.modelCents)}</td>
                <td>{r.diffPct === null ? (r.matches ? 'matches' : 'off') : `${r.diffPct > 0 ? '+' : ''}${r.diffPct}%`}{r.matches ? '' : ' ⚠'}</td>
                <td className="bud-hint">{r.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface Field { key: string; label: string; type?: 'text' | 'number' | 'month' | 'select'; options?: Array<[string, string]> }
interface ListSection { key: string; title: string; add: string; fields: Field[]; blank: () => Record<string, unknown> }
const LISTS: ListSection[] = [
  { key: 'revenue', title: 'Revenue', add: 'Add revenue line', blank: () => ({ name: '', unitsPerMonth: '', unitPrice: '', cogsPct: '' }), fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'startMonth', label: 'Starts', type: 'month' }, { key: 'unitsPerMonth', label: 'Units a month' },
    { key: 'unitPrice', label: 'Price' }, { key: 'unitGrowthPctPerMonth', label: 'Growth % a month' }, { key: 'priceGrowthPctPerYear', label: 'Price rise % a year' }, { key: 'cogsPct', label: 'Direct cost %' },
  ] },
  { key: 'staff', title: 'Staff', add: 'Add role', blank: () => ({ role: '', count: '', monthlySalary: '' }), fields: [
    { key: 'role', label: 'Role', type: 'text' }, { key: 'count', label: 'Headcount' }, { key: 'monthlySalary', label: 'Salary a month' },
    { key: 'burdenPct', label: 'Benefits and payroll tax %' }, { key: 'startMonth', label: 'Starts', type: 'month' }, { key: 'endMonth', label: 'Ends', type: 'month' },
  ] },
  { key: 'expenses', title: 'Expenses', add: 'Add expense', blank: () => ({ name: '', kind: 'fixed', monthlyAmount: '' }), fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'kind', label: 'Kind', type: 'select', options: [['fixed', 'Fixed a month'], ['percent_of_revenue', '% of revenue']] },
    { key: 'monthlyAmount', label: 'Amount a month' }, { key: 'pct', label: '% of revenue' }, { key: 'startMonth', label: 'Starts', type: 'month' }, { key: 'growthPctPerYear', label: 'Rise % a year' },
  ] },
  { key: 'capex', title: 'Equipment and property', add: 'Add purchase', blank: () => ({ name: '', month: '', amount: '', usefulLifeMonths: 60 }), fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'month', label: 'Bought', type: 'month' }, { key: 'amount', label: 'Amount' }, { key: 'usefulLifeMonths', label: 'Life in months' },
  ] },
  { key: 'equity', title: 'Owner investment', add: 'Add investment', blank: () => ({ month: '', amount: '' }), fields: [
    { key: 'month', label: 'Month', type: 'month' }, { key: 'amount', label: 'Amount' },
  ] },
  { key: 'loans', title: 'Loans', add: 'Add loan', blank: () => ({ name: '', month: '', principal: '', annualRatePct: '', termMonths: '' }), fields: [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'month', label: 'Drawn', type: 'month' }, { key: 'principal', label: 'Amount' },
    { key: 'annualRatePct', label: 'Interest % a year' }, { key: 'termMonths', label: 'Term in months' },
  ] },
];
const OPENING: Field[] = [
  { key: 'cash', label: 'Cash' }, { key: 'receivables', label: 'Receivables' }, { key: 'inventory', label: 'Inventory' }, { key: 'fixedAssets', label: 'Equipment and property' },
  { key: 'fixedAssetsLifeMonths', label: 'Their remaining life, months' }, { key: 'payables', label: 'Payables' }, { key: 'debt', label: 'Debt' },
  { key: 'debtAnnualRatePct', label: 'Its interest % a year' }, { key: 'debtRemainingMonths', label: 'Months left on it' },
];
const WORKING: Field[] = [{ key: 'receivableDays', label: 'Days customers take to pay' }, { key: 'inventoryDays', label: 'Days of stock held' }, { key: 'payableDays', label: 'Days taken to pay suppliers' }];

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);
const shown = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

function Input({ field, value, onChange, id }: { field: Field; value: unknown; onChange: (v: string) => void; id: string }) {
  if (field.type === 'select') {
    return <select id={id} className="bud-input" value={shown(value)} onChange={e => onChange(e.target.value)}>{field.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
  }
  return <input id={id} className="bud-input" type={field.type === 'month' ? 'month' : 'text'} inputMode={field.type === undefined ? 'decimal' : undefined} value={shown(value)} onChange={e => onChange(e.target.value)} />;
}

function AssumptionsForm({ initial, busy, onSave, onCancel }: { initial: Assumptions; busy: boolean; onSave: (a: Assumptions) => Promise<string | null>; onCancel: () => void }) {
  const [a, setA] = useState<Assumptions>(initial);
  const [error, setError] = useState<string | null>(null);
  const set = (key: string, value: unknown) => setA(prev => ({ ...prev, [key]: value }));
  const setIn = (group: string, key: string, value: string) => setA(prev => ({ ...prev, [group]: { ...rec(prev[group]), [key]: value } }));
  const setRow = (list: string, i: number, key: string, value: string) => setA(prev => ({ ...prev, [list]: rows(prev[list]).map((r, n) => (n === i ? { ...r, [key]: value } : r)) }));
  async function go(e: FormEvent) {
    e.preventDefault();
    setError(await onSave(a));
  }
  return (
    <form className="pf-form" onSubmit={e => void go(e)} aria-label="Assumptions">
      <fieldset className="pf-group"><legend>Basics</legend>
        <label className="bud-field"><span>First month</span><input className="bud-input" type="month" value={shown(a['startMonth'])} onChange={e => set('startMonth', e.target.value)} /></label>
        <label className="bud-field"><span>Years</span>
          <select className="bud-input" value={shown(a['years'])} onChange={e => set('years', Number(e.target.value))}><option value="3">3</option><option value="5">5</option></select>
        </label>
        <label className="bud-field"><span>Currency</span><input className="bud-input" maxLength={3} value={shown(a['currency'])} onChange={e => set('currency', e.target.value.toUpperCase())} /></label>
        <label className="bud-field"><span>Tax rate %</span><input className="bud-input" inputMode="decimal" value={shown(a['taxRatePct'])} onChange={e => set('taxRatePct', e.target.value)} /></label>
      </fieldset>
      <fieldset className="pf-group"><legend>Opening balance sheet</legend>
        {OPENING.map(f => <label key={f.key} className="bud-field"><span>{f.label}</span><Input id={`pf-open-${f.key}`} field={f} value={rec(a['opening'])[f.key]} onChange={v => setIn('opening', f.key, v)} /></label>)}
      </fieldset>
      {LISTS.map(section => (
        <fieldset key={section.key} className="pf-group pf-list"><legend>{section.title}</legend>
          {rows(a[section.key]).length === 0 && <p className="dash-card-quiet">None.</p>}
          {rows(a[section.key]).map((row, i) => (
            <div key={i} className="pf-row" role="group" aria-label={`${section.title} ${i + 1}`}>
              {section.fields.map(f => (
                <label key={f.key} className="bud-field"><span>{f.label}</span><Input id={`pf-${section.key}-${i}-${f.key}`} field={f} value={row[f.key]} onChange={v => setRow(section.key, i, f.key, v)} /></label>
              ))}
              <button type="button" className="bud-link" onClick={() => set(section.key, rows(a[section.key]).filter((_, n) => n !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => set(section.key, [...rows(a[section.key]), section.blank()])}>{section.add}</button>
        </fieldset>
      ))}
      <fieldset className="pf-group"><legend>Working capital</legend>
        {WORKING.map(f => <label key={f.key} className="bud-field"><span>{f.label}</span><Input id={`pf-wc-${f.key}`} field={f} value={rec(a['workingCapital'])[f.key]} onChange={v => setIn('workingCapital', f.key, v)} /></label>)}
      </fieldset>
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save draft'}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export function ProForma({ nodeId, client = proFormaClient }: { nodeId: string; client?: Pick<ProFormaClient, 'loadProForma' | 'saveDraft' | 'discardDraft' | 'adopt' | 'saveToFiles' | 'workbookHref'> }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [view, setView] = useState<'years' | 'months'>('years');
  const [year, setYear] = useState(0);
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadProForma(nodeId);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const pf = data?.proForma ?? null;
  const showing = pf?.draft ?? pf?.current ?? null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;

  async function change(work: () => Promise<unknown>, done?: string): Promise<string | null> {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      setNote({ kind: 'error', text: said(err) });
      return said(err);
    }
    await refresh();
    setBusy(false);
    if (done) setNote({ kind: 'ok', text: done });
    return null;
  }

  const periods = showing ? (view === 'years' ? showing.statements.years : showing.statements.months.slice(year * 12, year * 12 + 12)) : [];
  const years = showing?.statements.years.length ?? 0;

  return (
    <ProjectsShell active="proforma" nodeId={nodeId}>
      <ProjectsGate load={load} />
      {data && pf && (
        <>
          <section className="dash-card" aria-labelledby="pf-h">
            <div className="ven-head">
              <div>
                <h2 id="pf-h" className="dash-card-title">Pro forma{node ? ` · ${pathNames(data.nodes, nodeId).join(' › ')}` : ''}</h2>
                <p className="bud-hint">
                  {pf.current ? `Version ${pf.current.version} is current.` : 'Nothing adopted yet.'}
                  {pf.draft ? ` A draft (version ${pf.draft.version}) is being written${pf.draft.origin !== 'typed' ? `: ${pf.draft.origin}` : ''}.` : ''}
                </p>
              </div>
              <div className="ven-actions">
                {!editing && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => setEditing(true)}>{pf.draft ? 'Edit draft' : 'Write a draft'}</button>}
                {pf.draft && !editing && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void change(() => client.adopt(nodeId, pf.draft!.revision), `Version ${pf.draft!.version} adopted.`)}>Adopt draft</button>}
                {pf.draft && !editing && <button type="button" className="bud-link" disabled={busy} onClick={() => void change(() => client.discardDraft(nodeId), 'Draft discarded.')}>Discard draft</button>}
                {showing && <a className="btn btn-secondary btn-sm" href={client.workbookHref(nodeId, showing.version)} download>Download .xlsx</a>}
                {pf.current && <button type="button" className="bud-link" disabled={busy} onClick={() => void change(async () => { const r = await client.saveToFiles(nodeId); setNote({ kind: 'ok', text: r.alreadyThere ? `${r.filename} is already in Files.` : `Saved ${r.filename} to Files.` }); })}>Save to Files</button>}
              </div>
            </div>
            <p className="bud-hint">
              Have a pro forma already? <a className="bud-link" href="/chat?attach=1">Attach it in chat</a> and ask the Project Manager to set up the assumptions from it. It checks the
              model's totals against your spreadsheet and shows any that differ.
            </p>
            {note && <p className={note.kind === 'error' ? 'bud-error' : 'bud-ok'} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
            {editing && (
              <AssumptionsForm initial={(pf.draft ?? pf.current)?.assumptions ?? blankAssumptions()} busy={busy} onCancel={() => setEditing(false)}
                onSave={async a => {
                  const base = pf.draft ?? pf.current;
                  const refused = await change(() => client.saveDraft(nodeId, a, base?.targets ?? [], pf.draft?.revision ?? null), 'Draft saved.');
                  if (!refused) setEditing(false);
                  return refused;
                }} />
            )}
          </section>

          {!showing && !editing && <p className="dash-card-quiet">No pro forma yet. Write a draft, or attach an existing one in chat.</p>}

          {showing && (
            <>
              <CalibrationTable v={showing} />
              <section className="dash-card" aria-labelledby="pf-st-h">
                <div className="ven-head">
                  <h2 id="pf-st-h" className="dash-card-title">{showing.status === 'draft' ? `Draft version ${showing.version}` : `Version ${showing.version}`} · {showing.statements.currency}</h2>
                  <div className="ven-actions" role="group" aria-label="Show">
                    <button type="button" className={`btn btn-sm ${view === 'years' ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={view === 'years'} onClick={() => setView('years')}>By year</button>
                    <button type="button" className={`btn btn-sm ${view === 'months' ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={view === 'months'} onClick={() => setView('months')}>By month</button>
                    {view === 'months' && (
                      <select className="bud-input pf-year" aria-label="Year" value={year} onChange={e => setYear(Number(e.target.value))}>
                        {Array.from({ length: years }, (_, i) => <option key={i} value={i}>Year {i + 1}</option>)}
                      </select>
                    )}
                  </div>
                </div>
                <Checks s={showing.statements} />
                {STATEMENTS.map(st => <StatementTable key={st.title} title={st.title} lines={st.lines} periods={periods} />)}
              </section>
            </>
          )}
        </>
      )}
    </ProjectsShell>
  );
}

export default function ProFormaRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/proforma' });
  return <ProForma nodeId={nodeId} />;
}
