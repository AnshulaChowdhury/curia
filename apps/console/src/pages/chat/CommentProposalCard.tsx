// The comments the assistant proposes to add to the budget, drawn from what the server stored, not from what the
// assistant said. Nothing is added until the owner presses Apply or replies "yes".

import { formatMonth } from '../budget-utils.js';
import type { CommentProposal, ProposedComment } from './comment-proposal-client.js';

export function placeText({ category, month }: ProposedComment): string {
  if (category !== null && month !== null) return `${category}, ${formatMonth(month)}`;
  return category !== null ? `Category ${category}` : `Month ${formatMonth(month!)}`;
}

export function CommentProposalCard({ proposal, outcome, error, busy, onApply, onDiscard, onDismiss }: {
  proposal: CommentProposal | null; outcome: string | null; error: string | null; busy: boolean;
  onApply: () => void; onDiscard: () => void; onDismiss: () => void;
}) {
  if (!proposal) {
    if (!outcome && !error) return null;
    return (
      <div className="chat-proposal" role="status">
        {outcome && <span>{outcome} <a href="/budget/budgets">Open Budgets</a></span>}
        {error && <span className="bud-error">{error}</span>}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Close</button>
      </div>
    );
  }
  return (
    <section className="chat-proposal is-waiting" aria-labelledby="comment-proposal-h">
      <h2 id="comment-proposal-h" className="dash-card-title">Proposed budget comments: {proposal.changes.length}</h2>
      <p className="bud-hint">Nothing has been added yet. Reply “yes” or press Apply.</p>
      <ul className="bud-rule-changes">
        {proposal.changes.map(c => (
          <li key={`${c.categoryId} ${c.month} ${c.text}`}>
            <strong>{placeText(c)}</strong>: <span className="bud-comment-text">{c.text}</span>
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
