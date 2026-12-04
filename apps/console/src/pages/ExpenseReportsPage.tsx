// Company Books, Expense reports: what the owner paid personally for the company, one report per period, location and
// account label. Drafts are built from the budget when this page opens; a submitted report is then repaid, tracked
// here. A report and its repayments go to QuickBooks only when the owner sends a preview of them (ExpenseQuickBooks).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { BooksShell } from './BooksShell.js';
import { QboSelect } from './QboSelect.js';
import { Preview, SendPill, SendState } from './ExpenseQuickBooks.js';
import { formatCents, parseDollarsToCents, centsToDollarInput } from './budget-utils.js';
import {
  ExpenseFailed, FREQUENCY_LABEL, STATE_LABEL, expenseClient,
  type BankRow, type ExpenseClient, type ExpenseOverview, type Frequency, type PaymentInput, type QboLists, type ReportDetail,
  type ReportLine, type ReportSummary, type SendPreview, type Warning,
} from './expense-data.js';

const PILL: Record<ReportSummary['state'], string> = { draft: 'pending', submitted: 'open', part_paid: 'provisional', paid: 'confirmed' };
const REF_COLUMNS = [
  { key: 'expenseAccount', send: 'accountId', list: 'expenseAccounts', label: 'Expense account' },
  { key: 'taxCode', send: 'taxCodeId', list: 'taxCodes', label: 'Tax code' },
  { key: 'qboClass', send: 'classId', list: 'classes', label: 'Class' },
] as const;

const day = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const span = (r: ReportSummary): string => `${day(r.periodStart)} to ${day(r.periodEnd)}`;
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

function Status({ report }: { report: ReportSummary }) {
  return <span className={`status-pill ${PILL[report.state]}`}>{STATE_LABEL[report.state]}</span>;
}

// -- setup -------------------------------------------------------------------------------------------------------

function Setup({ page, lists, busy, onSettings, onVendor }: {
  page: ExpenseOverview; lists: QboLists | null; busy: boolean;
  onSettings: (s: ExpenseOverview['settings']) => void; onVendor: (labelId: string, vendorId: string | null) => void;
}) {
  const [draft, setDraft] = useState(page.settings);
  useEffect(() => { setDraft(page.settings); }, [page.settings]);
  const changed = draft.frequency !== page.settings.frequency || draft.startDate !== page.settings.startDate;
  return (
    <section className="dash-card" aria-labelledby="exp-setup-h">
      <h2 id="exp-setup-h" className="dash-card-title">Report setup</h2>
      <form className="exp-form" onSubmit={e => { e.preventDefault(); onSettings(draft); }}>
        <label className="bud-field">
          <span>Frequency</span>
          <select className="bud-input" value={draft.frequency} onChange={e => setDraft({ ...draft, frequency: e.target.value as Frequency })}>
            {Object.entries(FREQUENCY_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="bud-field">
          <span>Reports start from</span>
          <input className="bud-input" type="date" required value={draft.startDate} onChange={e => setDraft({ ...draft, startDate: e.target.value })} />
        </label>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !changed || !draft.startDate}>Save setup</button>
      </form>
      <p className="bud-hint">
        Which categories count, and their QuickBooks Location, Class, account and tax code, are set on{' '}
        <Link to="/budget/categories">Household Budget, Categories</Link>. Changing the setup regroups drafts only.
      </p>
      <h3 className="exp-sub">Who is paid, by account label</h3>
      {lists && !lists.connected && <p className="bud-error" role="alert">{lists.message}</p>}
      {page.labels.length === 0 ? (
        <p className="bud-hint">No labels yet. Label your accounts on <Link to="/budget">Household Budget, Overview</Link>.</p>
      ) : (
        <div className="exp-choices">
          {page.labels.map(l => (
            <label key={l.id} className="bud-field">
              <span>{l.name}</span>
              <QboSelect name={`Vendor paid for ${l.name}`} options={lists?.vendors ?? []} value={l.vendor} empty="Nobody yet"
                disabled={busy || !lists?.connected} onChange={id => onVendor(l.id, id)} />
            </label>
          ))}
        </div>
      )}
    </section>
  );
}

function Attention({ page }: { page: ExpenseOverview }) {
  const { noLocation, unlabelled } = page.attention;
  if (noLocation.length === 0 && unlabelled.length === 0) return null;
  const count = (n: number) => `${n} expense${n === 1 ? '' : 's'}`;
  return (
    <section className="dash-card" aria-labelledby="exp-attn-h">
      <h2 id="exp-attn-h" className="dash-card-title">Needs attention</h2>
      <ul className="bud-list">
        {noLocation.map(c => (
          <li key={c.categoryId}>
            <b>{c.name}</b> has no Location, so {count(c.transactions)} in it {c.transactions === 1 ? 'is' : 'are'} on no report.{' '}
            <Link to="/budget/categories">Set it on Categories</Link>.
          </li>
        ))}
        {unlabelled.map(a => (
          <li key={a.account}>
            <b>{a.account}</b> has no label ({count(a.transactions)}): choose who is paid on its draft, or{' '}
            <Link to="/budget">label the account</Link>.
          </li>
        ))}
      </ul>
    </section>
  );
}

// -- one report --------------------------------------------------------------------------------------------------

function Lines({ report, lists, busy, onChange, onMove, onLeaveOff }: {
  report: ReportDetail; lists: QboLists | null; busy: boolean;
  onChange: (line: ReportLine, changes: Parameters<ExpenseClient['updateLine']>[2]) => void;
  onMove: (line: ReportLine, to: 'next' | 'back') => void; onLeaveOff: (line: ReportLine) => void;
}) {
  const draft = report.state === 'draft';
  return (
    <ul className="bud-list" aria-label="Expenses on this report">
      {report.lines.map(line => {
        const what = line.payee || line.description || 'Expense';
        const name = `${what} on ${line.date}`;
        return (
          <li key={line.id} className="exp-line">
            <div className="bud-mini-row">
              <div className="exp-what">
                <div className="bud-name">{what}</div>
                <div className="bud-hint">
                  {day(line.date)} · {line.account} · {line.categoryName}{line.splitPart ? ' · part of a split transaction' : ''}{line.moved ? ' · moved to a later report' : ''}
                </div>
                {line.changes.map(c => <div key={c} className="bud-err">{c}</div>)}
              </div>
              <div className="exp-money">{formatCents(line.amountCents)}</div>
            </div>
            <div className="exp-choices">
              {REF_COLUMNS.map(c => {
                const value = line[c.key];
                const own = line.own[c.key];
                return (
                  <div key={c.key} className="bud-field">
                    <span>{c.label}</span>
                    {draft ? (
                      <QboSelect name={`${c.label} for ${name}`} options={lists?.[c.list] ?? []} value={own ? value : null}
                        empty={own ? 'Use the category’s' : value ? `${value.name} (from category)` : 'Choose…'}
                        disabled={busy || !lists?.connected} onChange={id => onChange(line, { [c.send]: id })} />
                    ) : <span className="exp-fixed">{value?.name}</span>}
                  </div>
                );
              })}
              <div className="bud-field">
                <span>Memo</span>
                {draft ? (
                  <input key={line.memo} className="bud-input" aria-label={`Memo for ${name}`} defaultValue={line.memo} maxLength={500}
                    onBlur={e => { if (e.target.value.trim() !== line.memo) onChange(line, { memo: e.target.value.trim() }); }} />
                ) : <span className="exp-fixed">{line.memo || '—'}</span>}
              </div>
            </div>
            <div className="bud-mini-row">
              <label className="bud-check">
                <input type="checkbox" aria-label={`Receipt kept for ${name}`} checked={line.receiptKept} disabled={busy}
                  onChange={e => onChange(line, { receiptKept: e.target.checked })} />
                <span>Receipt kept</span>
              </label>
              {draft && (
                <div className="bud-row-actions">
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onMove(line, 'next')}
                    aria-label={`Move ${name} to the next report`}>Move to next report</button>
                  {line.moved && (
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onMove(line, 'back')}
                      aria-label={`Bring ${name} back`}>Bring back</button>
                  )}
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onLeaveOff(line)}
                    aria-label={`Leave off ${name}`}>Leave off</button>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Repayment({ report, rows, busy, onPay, onRemove, onBad, onPreview, onSettle }: {
  report: ReportDetail; rows: BankRow[] | null; busy: boolean;
  onPay: (payment: PaymentInput) => void; onRemove: (paymentId: string) => void; onBad: (message: string) => void;
  onPreview: (paymentId: string) => void; onSettle: (sendId: string, how: 'check' | 'discard') => void;
}) {
  const owed = report.outstandingCents;
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [byHand, setByHand] = useState({ paidOn: '', amount: '', note: '' });
  // A row that settles the report exactly comes first; otherwise newest first, as the server sends them.
  const offered = [...(rows ?? [])].sort((a, b) => Number(b.remainingCents === owed) - Number(a.remainingCents === owed));

  function apply(row: BankRow, typed: string) {
    const cents = parseDollarsToCents(typed);
    if (!cents) return onBad('Enter the amount to apply, in dollars and cents.');
    onPay({ batchId: row.batchId, rowId: row.rowId, amountCents: cents });
  }
  function record(e: FormEvent) {
    e.preventDefault();
    const cents = parseDollarsToCents(byHand.amount);
    if (!cents || !byHand.paidOn) return onBad('Enter the date and the amount paid.');
    onPay({ amountCents: cents, paidOn: byHand.paidOn, note: byHand.note.trim() });
  }

  return (
    <section className="dash-card" aria-labelledby="exp-pay-h">
      <h2 id="exp-pay-h" className="dash-card-title">Repayment</h2>
      {report.payments.length === 0 ? <p className="bud-hint">Nothing paid back yet.</p> : (
        <ul className="bud-list" aria-label="Payments on this report">
          {report.payments.map(p => (
            <li key={p.id} className="bud-mini-row">
              <div className="exp-what">
                <div>{p.bank ? p.bank.description : `Entered by hand${p.note ? `: ${p.note}` : ''}`}</div>
                <div className="bud-hint">{day(p.paidOn)}{p.bank ? ` · ${p.bank.account}` : ''}</div>
                {p.bank?.bookedNote && <div className="bud-hint">{p.bank.bookedNote}</div>}
                {p.send && (
                  <SendState send={p.send} what={`the payment of ${formatCents(p.amountCents)} on ${p.paidOn}`} busy={busy}
                    onSettle={how => onSettle(p.send!.id, how)} />
                )}
              </div>
              <div className="bud-row-actions">
                <span className="exp-money">{formatCents(p.amountCents)}</span>
                {!p.send && report.bill?.status === 'sent' && (
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onPreview(p.id)}
                    aria-label={`Preview the QuickBooks payment of ${formatCents(p.amountCents)} on ${p.paidOn}`}>Preview for QuickBooks</button>
                )}
                {!p.send && (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onRemove(p.id)}
                    aria-label={`Remove the payment of ${formatCents(p.amountCents)} on ${p.paidOn}`}>Remove</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {owed > 0 && (
        <>
          <h3 className="exp-sub">Apply a bank payment from Company Books</h3>
          <p className="bud-hint">A row you apply is held back from the books agent, including any part of it not applied.</p>
          {rows === null ? <p className="bud-hint">Loading…</p> : offered.length === 0 ? (
            <p className="bud-hint">No bank payments with money left. Upload the bank files on <Link to="/books">Review</Link>.</p>
          ) : (
            <ul className="bud-list exp-scroll" aria-label="Bank payments with money left">
              {offered.map(row => {
                const key = `${row.batchId}/${row.rowId}`;
                const typed = amounts[key] ?? centsToDollarInput(Math.min(owed, row.remainingCents));
                const name = `${row.description} on ${row.date}`;
                return (
                  <li key={key} className="bud-mini-row">
                    <div className="exp-what">
                      <div>{row.description}</div>
                      <div className="bud-hint">
                        {day(row.date)} · {row.account} · {formatCents(row.remainingCents)} left of {formatCents(row.amountCents)}
                      </div>
                      {row.notes.map(n => <div key={n} className="bud-hint">{n}</div>)}
                      {row.waitingForAgent && <div className="bud-err">Waiting for the books agent: undo its approval on Review first.</div>}
                    </div>
                    <div className="bud-row-actions">
                      <input className="bud-input exp-amount" inputMode="decimal" aria-label={`Amount to apply from ${name}`} value={typed}
                        onChange={e => setAmounts({ ...amounts, [key]: e.target.value })} />
                      <button type="button" className="btn btn-primary btn-sm" disabled={busy || row.waitingForAgent}
                        onClick={() => apply(row, typed)} aria-label={`Apply ${name}`}>Apply</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <h3 className="exp-sub">Or enter a payment that is in no bank file</h3>
          <form className="exp-form" onSubmit={record} noValidate>
            <label className="bud-field"><span>Date paid</span>
              <input className="bud-input" type="date" value={byHand.paidOn} onChange={e => setByHand({ ...byHand, paidOn: e.target.value })} /></label>
            <label className="bud-field"><span>Amount (CAD)</span>
              <input className="bud-input" inputMode="decimal" placeholder="0.00" value={byHand.amount} onChange={e => setByHand({ ...byHand, amount: e.target.value })} /></label>
            <label className="bud-field"><span>Note</span>
              <input className="bud-input" maxLength={200} value={byHand.note} onChange={e => setByHand({ ...byHand, note: e.target.value })} /></label>
            <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>Record payment</button>
          </form>
        </>
      )}
    </section>
  );
}

export function ReportView({ id, lists, client, onBack }: { id: string; lists: QboLists | null; client: ExpenseClient; onBack: () => void }) {
  const [report, setReport] = useState<ReportDetail | null>(null);
  const [rows, setRows] = useState<BankRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A payment the server wants confirmed first. */
  const [asking, setAsking] = useState<{ payment: PaymentInput; warnings: Warning[] } | null>(null);
  /** What would go to QuickBooks, while the owner looks at it. */
  const [preview, setPreview] = useState<{ paymentId: string | null; shown: SendPreview } | null>(null);

  const owing = report !== null && report.state !== 'draft' && report.outstandingCents > 0;
  const readRows = useCallback(async () => {
    try {
      setRows(await client.bankRows());
    } catch (err) {
      console.error('expense bank rows failed to load', err);
      setError(said(err));
    }
  }, [client]);
  useEffect(() => { if (owing) void readRows(); }, [owing, report?.paidCents, readRows]);

  /** Makes a change, then shows the report as it stands. A report whose last line left is gone. */
  const run = useCallback(async (change: () => Promise<ReportDetail | void>) => {
    setBusy(true); setError(null);
    try {
      setReport(await change() ?? await client.report(id));
    } catch (err) {
      console.error('expense report change failed', err);
      if (err instanceof ExpenseFailed && err.status === 404) {
        try {
          setReport(await client.report(id));
          setError(said(err));
        } catch (gone) {
          if (gone instanceof ExpenseFailed && gone.status === 404) return onBack();
          setError(said(gone));
        }
      } else {
        setError(said(err));
        // What the server holds may differ from what is on screen (a draft that changed, an unclear send): read it again.
        client.report(id).then(setReport).catch((again: unknown) => console.error('expense report failed to load', again));
      }
    } finally {
      setBusy(false);
    }
  }, [client, id, onBack]);
  useEffect(() => { void run(() => client.report(id)); }, [client, id, run]);

  function pay(payment: PaymentInput) {
    setAsking(null);
    void run(async () => {
      try {
        return await client.pay(id, payment);
      } catch (err) {
        if (err instanceof ExpenseFailed && err.warnings.length > 0) {
          setAsking({ payment, warnings: err.warnings });
          return client.report(id);
        }
        throw err;
      }
    });
  }

  /** Reads what would be posted; for a payment, from the account chosen (or the one suggested). */
  function look(paymentId: string | null, accountId: string | null = null) {
    void run(async () => {
      setPreview(null);
      const shown = paymentId === null ? await client.previewBill(id) : await client.previewPayment(id, paymentId, accountId);
      setPreview({ paymentId, shown });
      return client.report(id);
    });
  }
  function send(confirm: string[]) {
    if (!preview?.shown.hash) return;
    const { paymentId, shown } = preview;
    // Closed whatever happens: after a failure the report says where things stand, and a new preview is needed.
    setPreview(null);
    void run(() => (paymentId === null
      ? client.sendBill(id, shown.hash!, confirm)
      : client.sendPayment(id, paymentId, shown.accountId!, shown.hash!, confirm)));
  }
  function settle(sendId: string, how: 'check' | 'discard') {
    setPreview(null);
    void run(() => client.settleSend(sendId, how));
  }

  if (!report) {
    return (
      <>
        <button type="button" className="btn btn-secondary btn-sm exp-back" onClick={onBack}>All reports</button>
        <p className={error ? 'bud-error' : 'dash-card-quiet'} role="status">{error ?? 'Loading…'}</p>
      </>
    );
  }
  const draft = report.state === 'draft';
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm exp-back" onClick={onBack}>All reports</button>
      <section className="dash-card" aria-labelledby="exp-report-h">
        <h2 id="exp-report-h" className="dash-card-title">Report #{report.number} <Status report={report} /></h2>
        <p className="bud-hint">{span(report)} · {report.location.name} · {report.label?.name ?? 'No account label'}</p>
        <div className="exp-form">
          <div className="bud-field">
            <span>Paid to</span>
            {draft ? (
              <QboSelect name="Paid to" options={lists?.vendors ?? []} value={report.ownVendor ? report.vendor : null}
                empty={report.ownVendor ? 'Use the label’s payee' : report.vendor ? `${report.vendor.name} (from label)` : 'Choose…'}
                disabled={busy || !lists?.connected} onChange={vendorId => void run(() => client.updateReport(id, { vendorId }))} />
            ) : <b>{report.vendor?.name}</b>}
          </div>
          <div className="bud-field">
            <span>Bill date</span>
            {draft ? (
              <input key={report.billDate} className="bud-input" type="date" aria-label="Bill date" defaultValue={report.billDate} disabled={busy}
                onBlur={e => { if (e.target.value && e.target.value !== report.billDate) void run(() => client.updateReport(id, { billDate: e.target.value })); }} />
            ) : <b>{day(report.billDate)}</b>}
          </div>
          {draft && report.ownBillDate && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => client.updateReport(id, { billDate: null }))}>
              Use the latest expense date
            </button>
          )}
        </div>
        <dl className="exp-figures">
          <div><dt>Total</dt><dd>{formatCents(report.totalCents)}</dd></div>
          <div><dt>Paid back</dt><dd>{formatCents(report.paidCents)}</dd></div>
          <div><dt>Outstanding</dt><dd>{formatCents(report.outstandingCents)}</dd></div>
        </dl>
        {error && <p className="bud-error" role="alert">{error}</p>}
        {draft && lists && !lists.connected && <p className="bud-error" role="alert">{lists.message}</p>}
        <Lines report={report} lists={lists} busy={busy}
          onChange={(line, changes) => void run(() => client.updateLine(id, line.id, changes))}
          onMove={(line, to) => void run(() => client.moveLine(id, line.id, to))}
          onLeaveOff={line => void run(() => client.leaveOff(id, line.id))} />
        <div className="exp-form">
          {draft ? (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy}
              onClick={() => void run(() => client.submit(id, report.lines.map(l => l.id)))}>Submit report</button>
          ) : report.bill ? (
            <p className="bud-hint">A report with its bill in QuickBooks cannot be reopened.</p>
          ) : report.paidCents === 0 ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => client.reopen(id))}>Reopen</button>
          ) : <p className="bud-hint">Remove its payments to reopen this report.</p>}
        </div>
      </section>
      {!draft && (
        <section className="dash-card" aria-labelledby="exp-qbo-h">
          <h2 id="exp-qbo-h" className="dash-card-title">QuickBooks</h2>
          {report.bill ? (
            <SendState send={report.bill} what="the bill" busy={busy} onSettle={how => settle(report.bill!.id, how)} />
          ) : (
            <p className="bud-hint">Not sent. It becomes a bill owed to {report.vendor?.name} in Accounts Payable.</p>
          )}
          <div className="bud-row-actions exp-send-row">
            {!report.bill && (
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => look(null)}>Preview bill</button>
            )}
            {(report.bill || report.payments.some(p => p.send)) && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy}
                onClick={() => { setPreview(null); void run(() => client.refreshQuickBooks(id)); }}>Refresh from QuickBooks</button>
            )}
          </div>
        </section>
      )}
      {preview && (
        <Preview key={`${preview.paymentId}-${preview.shown.hash}`} preview={preview.shown} busy={busy} onSend={send}
          onAccount={accountId => look(preview.paymentId, accountId)} onCancel={() => setPreview(null)}
          onLink={(qboId, confirm) => {
            const { paymentId, shown } = preview;
            setPreview(null);
            void run(() => client.linkPayment(id, paymentId!, qboId, shown.accountId, confirm));
          }} />
      )}
      {asking && (
        <div className="dash-card" role="alertdialog" aria-labelledby="exp-ask-h">
          <h2 id="exp-ask-h" className="dash-card-title">Check before recording</h2>
          <ul className="bud-list">{asking.warnings.map(w => <li key={w.kind}>{w.message}.</li>)}</ul>
          <div className="bud-row-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy}
              onClick={() => pay({ ...asking.payment, confirm: [...(asking.payment.confirm ?? []), ...asking.warnings.map(w => w.kind)] })}>
              Record anyway
            </button>
            {/* Focus brings the question into view, on the choice that records nothing. */}
            <button type="button" className="btn btn-secondary btn-sm" autoFocus onClick={() => setAsking(null)}>Cancel</button>
          </div>
        </div>
      )}
      {!draft && (
        <Repayment report={report} rows={rows} busy={busy} onPay={pay} onBad={setError} onPreview={look} onSettle={settle}
          onRemove={paymentId => void run(() => client.removePayment(id, paymentId))} />
      )}
    </>
  );
}

// -- the page ----------------------------------------------------------------------------------------------------

export function ExpenseReports({ client = expenseClient }: { client?: ExpenseClient }) {
  const [page, setPage] = useState<ExpenseOverview | null>(null);
  const [lists, setLists] = useState<QboLists | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setPage(await client.overview());
    } catch (err) {
      console.error('expense reports failed to load', err);
      setError(said(err));
    }
  }, [client]);
  useEffect(() => { if (!openId) void load(); }, [openId, load]);
  useEffect(() => {
    client.lists().then(setLists).catch((err: unknown) => {
      console.error('QuickBooks lists failed to load', err);
      setError('The QuickBooks lists could not be loaded.');
    });
  }, [client]);
  const back = useCallback(() => setOpenId(null), []);

  async function save(change: () => Promise<void>) {
    setBusy(true); setError(null);
    try {
      await change();
    } catch (err) {
      console.error('expense setup change failed', err);
      setError(said(err));
    }
    await load();
    setBusy(false);
  }

  if (openId) return <ReportView key={openId} id={openId} lists={lists} client={client} onBack={back} />;
  if (!page) return <p className={error ? 'bud-error' : 'dash-card-quiet'} role="status">{error ?? 'Loading…'}</p>;
  const owed = page.reports.reduce((sum, r) => sum + (r.state === 'draft' ? 0 : r.outstandingCents), 0);
  const drafted = page.reports.reduce((sum, r) => sum + (r.state === 'draft' ? r.totalCents : 0), 0);
  return (
    <>
      {error && <p className="bud-error" role="alert">{error}</p>}
      <section className="dash-card" aria-labelledby="exp-list-h">
        <h2 id="exp-list-h" className="dash-card-title">Expense reports</h2>
        {page.reports.length === 0 ? (
          <p className="bud-hint">No reports yet. A draft appears here once a Company Expense category with a Location has spending from the start date.</p>
        ) : (
          <>
            <p className="bud-hint">Still owed on submitted reports: <b>{formatCents(owed)}</b>. In drafts: <b>{formatCents(drafted)}</b>.</p>
            <div className="bud-table-wrap"><table className="bud-table exp-stack">
              <thead>
                <tr>
                  <th scope="col">Report</th><th scope="col">Period</th><th scope="col">Location</th><th scope="col">Label</th><th scope="col">Paid to</th>
                  <th scope="col" className="bud-right">Total</th><th scope="col" className="bud-right">Paid back</th>
                  <th scope="col" className="bud-right">Outstanding</th><th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {page.reports.map(r => (
                  <tr key={r.id}>
                    <td data-label="Report"><button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(r.id)} aria-label={`Open report ${r.number}`}>#{r.number}</button></td>
                    <td data-label="Period">{span(r)}</td>
                    <td data-label="Location">{r.location.name}</td>
                    <td data-label="Label">{r.label?.name ?? '—'}</td>
                    <td data-label="Paid to">{r.vendor?.name ?? <span className="bud-err">Not chosen</span>}</td>
                    <td data-label="Total" className="bud-right exp-nowrap">{formatCents(r.totalCents)}</td>
                    <td data-label="Paid back" className="bud-right exp-nowrap">{formatCents(r.paidCents)}</td>
                    <td data-label="Outstanding" className="bud-right exp-nowrap">{formatCents(r.outstandingCents)}</td>
                    <td data-label="Status">
                      <Status report={r} />
                      {r.billStatus && <div><SendPill status={r.billStatus} /></div>}
                      {r.changedCount > 0 && <div className="bud-err">{r.changedCount} changed in the budget</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </>
        )}
      </section>
      <Attention page={page} />
      <Setup page={page} lists={lists} busy={busy}
        onSettings={s => void save(() => client.saveSettings(s))}
        onVendor={(labelId, vendorId) => void save(() => client.setLabelVendor(labelId, vendorId))} />
      {page.leftOff.length > 0 && (
        <section className="dash-card" aria-labelledby="exp-off-h">
          <h2 id="exp-off-h" className="dash-card-title">Left off</h2>
          <ul className="bud-list">
            {page.leftOff.map(t => (
              <li key={t.transactionId} className="bud-mini-row">
                <span>{day(t.date)} · {t.payee} · {t.account} · {formatCents(t.amountCents)}</span>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void save(() => client.restore(t.transactionId))}
                  aria-label={`Restore ${t.payee} on ${t.date}`}>Restore</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function ExpenseReportsPage() {
  return (
    <BooksShell active="/books/expenses">
      <div className="bud-scroll">
        <div className="bud-body bud-body-wide">
          <ExpenseReports />
        </div>
      </div>
    </BooksShell>
  );
}
