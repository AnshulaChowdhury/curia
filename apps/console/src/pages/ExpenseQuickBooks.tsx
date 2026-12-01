// Sending an expense report to QuickBooks: the preview of exactly what would be posted, and where each entry stands.
// Nothing is sent except by the owner pressing Send on a preview.
import { useState } from 'react';
import { QboSelect } from './QboSelect.js';
import { formatCents } from './budget-utils.js';
import { SEND_LABEL, type LinkChoice, type SendInfo, type SendPreview, type SendStatus } from './expense-data.js';

const PILL: Record<SendStatus, string> = { sending: 'pending', unclear: 'blocked', sent: 'confirmed', mismatch: 'failed', gone: 'cancelled' };
const WHAT: Record<SendPreview['kind'], string> = { bill: 'bill', bill_payment: 'bill payment' };

export function SendPill({ status }: { status: SendStatus }) {
  return <span className={`status-pill ${PILL[status]}`}>{SEND_LABEL[status]}</span>;
}

/** Where one entry stands, with the things that can be done about it. */
export function SendState({ send, what, busy, onSettle }: {
  send: SendInfo; what: string; busy: boolean; onSettle: (how: 'check' | 'discard') => void;
}) {
  const waiting = send.status === 'sending' || send.status === 'unclear';
  const button = (how: 'check' | 'discard', label: string) => (
    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onSettle(how)} aria-label={`${label}: ${what}`}>{label}</button>
  );
  return (
    <div className="exp-send">
      <div className="bud-row-actions exp-send-row">
        <SendPill status={send.status} />
        <span className="bud-hint">
          {send.linked ? 'Linked to an entry already there' : `Reference ${send.docNumber}`}{send.qboId ? ` · QuickBooks entry ${send.qboId}` : ''}
        </span>
        {waiting && <>{button('check', 'Check QuickBooks')}{button('discard', 'Drop this attempt')}</>}
        {send.status === 'gone' && button('discard', 'Forget it')}
        {send.linked && send.status !== 'gone' && button('discard', 'Unlink')}
      </div>
      {send.problem && <p className="bud-err">{send.problem}.</p>}
      {send.status === 'mismatch' && <p className="bud-hint">Delete or correct it in QuickBooks, then refresh from QuickBooks.</p>}
    </div>
  );
}

/** One entry already in QuickBooks. Where it differs from the payment here, that is ticked before it can be linked. */
function Link({ link, busy, onLink }: { link: LinkChoice; busy: boolean; onLink: (confirm: string[]) => void }) {
  const [checked, setChecked] = useState(false);
  const differs = link.warnings.length > 0;
  return (
    <li className="exp-link">
      <div className="bud-mini-row">
        <span>
          {link.date} · {formatCents(link.totalCents)} · {link.account ?? 'account not shown'}{link.docNumber ? ` · ${link.docNumber}` : ''} · QuickBooks entry {link.qboId}
        </span>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || (differs && !checked)}
          onClick={() => onLink(link.warnings.map(w => w.kind))} aria-label={`Link QuickBooks entry ${link.qboId}`}>Link this one</button>
      </div>
      <p className="bud-hint">Pays {link.bills.map(b => `${formatCents(b.amountCents)} of report #${b.reportNumber}`).join(', ')}.</p>
      {differs && (
        <label className="bud-check">
          <input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />
          <span>{link.warnings.map(w => `${w.message}.`).join(' ')} It is still this payment.</span>
        </label>
      )}
    </li>
  );
}

export function Preview({ preview, busy, onSend, onAccount, onLink, onCancel }: {
  preview: SendPreview; busy: boolean; onSend: (confirm: string[]) => void; onAccount: (accountId: string | null) => void;
  onLink: (qboId: string, confirm: string[]) => void; onCancel: () => void;
}) {
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const what = WHAT[preview.kind];
  const confirmed = preview.warnings.every(w => ticked[w.kind]);
  const ready = preview.hash !== null && preview.blockers.length === 0;
  const chosen = preview.accounts.find(a => a.id === preview.accountId) ?? null;
  return (
    <section className="dash-card exp-preview" aria-labelledby="exp-preview-h">
      <h2 id="exp-preview-h" className="dash-card-title">Check the {what} before sending</h2>
      <p>
        To <b>{preview.company ?? 'your company'}</b> in QuickBooks
        {preview.environment === 'sandbox' ? ' (sandbox)' : ', your live books'}.
      </p>
      <p className="bud-hint">
        {preview.vendor} · dated {preview.date} · reference {preview.docNumber}
        {preview.location ? ` · location ${preview.location}` : ''}
        {preview.kind === 'bill' ? ' · amounts include sales tax' : ''}
      </p>
      {preview.bank && (
        <p className="bud-hint">
          From the bank payment of {formatCents(preview.bank.amountCents)} on {preview.bank.date} · {preview.bank.account} · {preview.bank.description}
        </p>
      )}
      {preview.kind === 'bill_payment' && (
        <label className="bud-field exp-account">
          <span>Paid from</span>
          <QboSelect name="Paid from" options={preview.accounts} value={chosen} empty="Choose…" disabled={busy} onChange={onAccount} />
        </label>
      )}
      <ul className="bud-list" aria-label={`What the ${what} holds`}>
        {preview.lines.map((l, i) => (
          <li key={i} className="bud-mini-row"><span className="exp-what">{l.text}</span><span className="exp-money">{formatCents(l.amountCents)}</span></li>
        ))}
        <li className="bud-mini-row"><b>Total</b><b className="exp-money">{formatCents(preview.totalCents)}</b></li>
      </ul>
      {preview.notes.map(n => <p key={n} className="bud-hint">{n}.</p>)}
      {preview.blockers.map(b => <p key={b} className="bud-error" role="alert">{b}.</p>)}
      {preview.links.length > 0 && (
        <>
          <h3 className="exp-sub">Already in QuickBooks?</h3>
          <p className="bud-hint">These payments pay the same bills, by at least these amounts. Linking records one here and sends nothing.</p>
          <ul className="bud-list">
            {preview.links.map(l => <Link key={l.qboId} link={l} busy={busy} onLink={confirm => onLink(l.qboId, confirm)} />)}
          </ul>
        </>
      )}
      {ready && preview.warnings.length > 0 && <h3 className="exp-sub">Before you send</h3>}
      {ready && preview.warnings.map(w => (
        <label key={w.kind} className="bud-check">
          <input type="checkbox" checked={!!ticked[w.kind]} onChange={e => setTicked({ ...ticked, [w.kind]: e.target.checked })} />
          <span>{w.message}. I have checked.</span>
        </label>
      ))}
      {preview.payload && (
        <details className="bud-table-toggle">
          <summary>Exactly what is sent</summary>
          <pre className="exp-payload">{JSON.stringify(preview.payload, null, 2)}</pre>
        </details>
      )}
      <div className="bud-row-actions exp-send-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !ready || !confirmed}
          onClick={() => onSend(preview.warnings.map(w => w.kind))}>Send {what} to QuickBooks</button>
        {/* Focus brings the preview into view, on the choice that sends nothing. */}
        <button type="button" className="btn btn-secondary btn-sm" autoFocus onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}
