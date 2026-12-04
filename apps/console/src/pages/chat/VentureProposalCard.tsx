// The changes to a business's plan that the assistant proposes, drawn from what the server stored, not from what the
// assistant said. Nothing is made until the owner presses Apply or replies "yes", and then every change is made or none.

import type { ChangeKind, VentureProposal } from './venture-proposal-client.js';

const KIND: Record<ChangeKind, string> = { goal: 'Goal', rock: 'Rock', task: 'Task', todo: 'To-do', issue: 'Issue', measurable: 'Measurable' };

export function VentureProposalCard({ proposal, outcome, error, busy, onApply, onDiscard, onDismiss }: {
  proposal: VentureProposal | null; outcome: string | null; error: string | null; busy: boolean;
  onApply: () => void; onDiscard: () => void; onDismiss: () => void;
}) {
  if (!proposal) {
    if (!outcome && !error) return null;
    return (
      <div className="chat-proposal" role="status">
        {outcome && <span>{outcome}</span>}
        {error && <span className="bud-error">{error}</span>}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Close</button>
      </div>
    );
  }
  return (
    <section className="chat-proposal is-waiting" aria-labelledby="venture-proposal-h">
      <h2 id="venture-proposal-h" className="dash-card-title">Proposed for {proposal.business}: {proposal.changes.length}</h2>
      <p className="bud-hint">Nothing has been changed yet. Reply “yes” or press Apply, and every one is made or none.</p>
      {proposal.summary && <p className="bud-hint">{proposal.summary}</p>}
      <ul className="bud-rule-changes">
        {proposal.changes.map((c, index) => (
          <li key={`${proposal.id} ${index}`}>
            <strong>{KIND[c.kind]}</strong>: <span className="bud-comment-text">{c.title}</span> <span className="bud-hint">({c.detail})</span>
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
