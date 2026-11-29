import { useCallback, useEffect, useState } from 'react';
import { BudgetShell } from './BudgetShell.js';
import { bankClient, runPlaidLink, runPlaidReconnect, BudgetApiError, type BankPhone } from './budget-banks.js';
import { PhoneChoice, PhoneForm, NO_NUMBER } from './ConnectPhones.js';

const RETURN_PATH = '/budget';

const message = (e: unknown, fallback: string) =>
  e instanceof BudgetApiError && e.locked ? 'Budget data is private to the owner.' : e instanceof Error ? e.message : fallback;

/**
 * Connect a bank with Plaid Link, or, with `?link=<id>`, log in to an existing connection's bank again. The server gives
 * only this exact path a CSP that allows cdn.plaid.com, and a CSP is fixed when the document loads. So this page is
 * reached by a full page load (a plain link, not router navigation) and returns the same way. The Plaid script is added
 * at runtime; there is no inline script.
 */
export default function BudgetConnectBankPage({ client = bankClient }: { client?: typeof bankClient }) {
  const reconnectId = new URLSearchParams(window.location.search).get('link');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Accounts left out as already connected: shown here, so it is read before leaving the page. */
  const [notice, setNotice] = useState<string | null>(null);
  /** Saved numbers; null until read. */
  const [phones, setPhones] = useState<BankPhone[] | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  /** The number a connection being logged in to again was made with. */
  const [usedId, setUsedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [saved, banks] = await Promise.all([client.phones(), reconnectId ? client.banks() : null]);
      setPhones(saved);
      setUsedId(banks?.links.find(l => l.id === reconnectId)?.phoneId ?? null);
    } catch (e) {
      setError(message(e, 'Could not load the saved numbers.'));
    }
  }, [client, reconnectId]);
  useEffect(() => { void load(); }, [load]);

  /** Runs a change to the saved numbers. False when it failed, with the reason shown. */
  async function change(fn: () => Promise<void>): Promise<boolean> {
    setBusy(true); setError(null);
    try { await fn(); setPhones(await client.phones()); return true; }
    catch (e) { setError(message(e, 'Something went wrong.')); return false; }
    finally { setBusy(false); }
  }

  async function start() {
    setBusy(true); setError(null);
    try {
      if (reconnectId) {
        if (await runPlaidReconnect(reconnectId, client)) { window.location.assign(RETURN_PATH); return; }
      } else {
        const result = await runPlaidLink(client, choice === NO_NUMBER ? null : choice);
        if (result?.notice) setNotice(result.notice);
        else if (result) { window.location.assign(RETURN_PATH); return; }
      }
    } catch (e) {
      setError(message(e, 'Could not start Plaid.'));
    }
    setBusy(false);
  }

  const used = phones?.find(p => p.id === usedId);
  /** With numbers saved, one of them (or none) has to be picked before connecting. */
  const unchosen = !reconnectId && !!phones?.length && choice === null;
  /** Until the numbers are read, connecting could skip the choice. */
  const loading = !reconnectId && phones === null && !error;

  return (
    <BudgetShell active="/budget">
      <section className="dash-card bud-narrow">
        <h3 className="dash-card-title">{reconnectId ? 'Reconnect a bank' : 'Connect a bank'}</h3>
        <p className="bud-hint">Plaid opens a secure window. Your bank login goes to your bank through Plaid and never reaches this app.</p>
        {error && <p className="bud-error" role="alert">{error}</p>}
        {notice && <p className="bud-hint" role="status">{notice}</p>}
        {reconnectId && phones && (
          <p className="bud-hint">{used ? `Plaid will be sent the number saved for ${used.name}, ending ${used.lastFour}.` : 'No saved number is recorded for this connection, so none is sent.'}</p>
        )}
        {!notice && !reconnectId && !!phones?.length && (
          <PhoneChoice phones={phones} choice={choice} disabled={busy} onChoose={setChoice}
            onRemove={id => void change(async () => { await client.removePhone(id); if (choice === id) setChoice(null); })} />
        )}
        {!notice && !reconnectId && phones && (
          <PhoneForm disabled={busy} onSave={(name, number) => change(async () => { setChoice((await client.savePhone(name, number)).id); })} />
        )}
        <div className="bud-row">
          {!notice && <button type="button" className="btn btn-primary btn-sm" disabled={busy || unchosen || loading} onClick={() => void start()}>{busy ? 'Working…' : 'Open Plaid'}</button>}
          <a className="btn btn-secondary btn-sm" href={RETURN_PATH}>Back</a>
        </div>
        {!notice && unchosen && <p className="bud-hint">Choose a number to continue.</p>}
      </section>
    </BudgetShell>
  );
}
