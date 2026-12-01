// Labelling a transaction as a transfer: the other account, and the transaction that is its other side if one is stored.
// Account names are bank or owner text and are rendered as text only.

import { useEffect, useState } from 'react';
import { formatCents, type BudgetTxn, type TransferChoice, type TransferSide } from './budget-utils.js';

const OUTSIDE = 'Outside these accounts';

/** "to Savings" for money out, "from Savings" for money in. */
export function transferText(amountCents: number, account: string | null): string {
  return `Transfer ${amountCents < 0 ? 'to' : 'from'} ${account ?? 'outside these accounts'}`;
}

/** The other side, as it is named when offered: its amount and date. */
export const sideText = (side: TransferSide): string => `${formatCents(side.amountCents)} on ${side.date}`;

export function TransferPicker({ txn, accounts, loadMatches, busy, onLabel, onCancel }: {
  txn: BudgetTxn;
  accounts: string[];
  /** Transactions in one account that could be the other side. */
  loadMatches: (id: string, account: string) => Promise<TransferSide[]>;
  busy: boolean;
  onLabel: (choice: TransferChoice) => void;
  onCancel: () => void;
}) {
  /** undefined: nothing chosen yet; null: outside. */
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  /** null while looking. */
  const [matches, setMatches] = useState<TransferSide[] | null>(null);
  const [peerId, setPeerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const who = txn.payee || txn.description;
  const direction = txn.amountCents < 0 ? 'to' : 'from';

  useEffect(() => {
    setError(null);
    setPeerId(null);
    if (!account) { setMatches([]); return; }
    let wanted = true;
    setMatches(null);
    loadMatches(txn.id, account).then(found => {
      if (!wanted) return;
      setMatches(found);
      setPeerId(found[0]?.id ?? null);
    }).catch((err: unknown) => {
      console.error('budget transfer matches failed', err);
      if (wanted) setError('Could not look for the other side. Choose the account again.');
    });
    return () => { wanted = false; };
  }, [account, txn.id, loadMatches]);

  return (
    <div className="bud-transfer">
      <label className="bud-field">
        <span>Transfer {direction}</span>
        <select className="bud-input" aria-label={`Transfer ${direction}, for ${who} on ${txn.date}`} disabled={busy}
          value={account === undefined ? '' : account === null ? OUTSIDE : `a:${account}`}
          onChange={e => setAccount(e.target.value === '' ? undefined : e.target.value === OUTSIDE ? null : e.target.value.slice(2))}>
          <option value="">Choose an account…</option>
          {accounts.filter(a => a !== txn.account).map(a => <option key={a} value={`a:${a}`}>{a}</option>)}
          <option value={OUTSIDE}>{OUTSIDE}</option>
        </select>
      </label>
      {!!account && matches && matches.length > 0 && (
        <label className="bud-field">
          <span>Other side, labelled too</span>
          <select className="bud-input" aria-label={`Other side of ${who} on ${txn.date}`} disabled={busy} value={peerId ?? ''}
            onChange={e => setPeerId(e.target.value || null)}>
            {matches.map(m => <option key={m.id} value={m.id}>{sideText(m)}</option>)}
            <option value="">None of these</option>
          </select>
        </label>
      )}
      {!!account && matches?.length === 0 && <p className="bud-hint">No matching amount in that account: only this transaction is labelled.</p>}
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-pick">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || account === undefined || matches === null || !!error}
          onClick={() => onLabel({ account: account!, peerId: account ? peerId : null })}>Label transfer</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
