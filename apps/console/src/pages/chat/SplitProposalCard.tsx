// The splits of transactions the assistant proposes, drawn from what the server stored, not from what the assistant
// said (ADR-095). Nothing is split until the owner presses Apply or replies "yes". Payee, account and notes are rendered
// as text only.

import { formatCents } from '../budget-utils.js';
import type { SplitProposal } from './split-proposal-client.js';

export function SplitProposalCard({ proposal, outcome, error, busy, onApply, onDiscard, onDismiss }: {
  proposal: SplitProposal | null; outcome: string | null; error: string | null; busy: boolean;
  onApply: () => void; onDiscard: () => void; onDismiss: () => void;
}) {
  if (!proposal) {
    if (!outcome && !error) return null;
    return (
      <div className="chat-proposal" role="status">
        {outcome && <span>{outcome} <a href="/budget/categorize">Open Categorize</a></span>}
        {error && <span className="bud-error">{error}</span>}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Close</button>
      </div>
    );
  }
  const n = proposal.changes.length;
  return (
    <section className="chat-proposal is-waiting" aria-labelledby="split-proposal-h">
      <h2 id="split-proposal-h" className="dash-card-title">Proposed split{n === 1 ? '' : 's'}: {n} transaction{n === 1 ? '' : 's'}</h2>
      <p className="bud-hint">Nothing has been split yet. Reply “yes” or press Apply. Each replaces the transaction’s category.</p>
      <ul className="bud-rule-changes bud-split-proposal">
        {proposal.changes.map(c => (
          <li key={c.transactionId}>
            <strong>{c.payee || 'A transaction'}</strong> <span className="bud-hint">{c.date} · {c.account}</span> {formatCents(c.amountCents)}
            <ul className="bud-txsplit-parts">
              {c.parts.map(p => (
                <li key={p.categoryId}>
                  <span>{p.category}</span>
                  <span className="bud-right">{formatCents(p.amountCents)}</span>
                  {p.note && <span className="bud-hint">{p.note}</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onApply}>{busy ? 'Working…' : 'Apply'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onDiscard}>Discard</button>
      </div>
    </section>
  );
}
