// The comments the assistant proposes to add to the budget, drawn from what the server stored, not from what the
// assistant said. Nothing is added until the owner presses Apply or replies "yes".

import { formatMonth } from '../budget-utils.js';
import type { CommentProposal, ProposedComment, WaitingComments } from './comment-proposal-client.js';

export function placeText({ category, month }: ProposedComment): string {
  if (category !== null && month !== null) return `${category}, ${formatMonth(month)}`;
  return category !== null ? `Category ${category}` : `Month ${formatMonth(month!)}`;
}

/** Which category a comment goes on: the one proposed, or any other open one. */
function CategoryPick({ comment, label, categories, waitingFor, disabled, onChoose }: {
  comment: ProposedComment; label: string; disabled: boolean; categories: WaitingComments['categories']; waitingFor: string[];
  onChoose: (categoryId: string | null) => void;
}) {
  const original = comment.proposed ?? comment;
  const name = original.category!;
  // The proposed category is the first choice, so it is not listed again.
  const others = categories.filter(c => c.id !== original.categoryId && c.name.toLowerCase() !== name.toLowerCase());
  if (others.length === 0 && !comment.proposed) return null;
  const chosen = comment.proposed ? comment.categoryId! : '';
  return (
    <select className="chat-proposal-type chat-proposal-pick" value={chosen} aria-label={label} disabled={disabled} onChange={e => onChoose(e.target.value || null)}>
      <option value="">{waitingFor.includes(name) ? `New: ${name}` : `${name} (proposed)`}</option>
      {others.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      {/* Closed since it was chosen: still named, so the box never shows a category the comment is not on. */}
      {chosen && !others.some(c => c.id === chosen) && <option value={chosen}>{comment.category}</option>}
    </select>
  );
}

export function CommentProposalCard({ proposal, outcome, error, busy, blocked = null, categories = [], onCategory, onApply, onDiscard, onDismiss }: {
  proposal: CommentProposal | null; outcome: string | null; error: string | null; busy: boolean;
  categories?: WaitingComments['categories'];
  /** Puts one comment on another category; null puts it back on the one proposed. */
  onCategory?: (index: number, categoryId: string | null) => void;
  /** Why applying cannot go ahead just now. */
  blocked?: string | null;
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
      <p className="bud-hint">Nothing has been added yet.{onCategory ? ' Choose another category if needed, then reply' : ' Reply'} “yes” or press Apply.</p>
      <ul className="bud-rule-changes">
        {proposal.changes.map((c, index) => (
          // By position: a comment keeps its place in the list when its category changes.
          <li key={`${proposal.id} ${index}`}>
            <strong>{placeText(c)}</strong>: <span className="bud-comment-text">{c.text}</span>
            {onCategory && c.category !== null && (
              <CategoryPick comment={c} label={`Category for comment ${index + 1}`} categories={categories}
                waitingFor={proposal.waitingFor ?? []} disabled={busy} onChoose={categoryId => onCategory(index, categoryId)} />
            )}
          </li>
        ))}
      </ul>
      {blocked && <p className="bud-hint" role="status">{blocked}</p>}
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || blocked !== null} onClick={onApply}>{busy ? 'Working…' : 'Apply'}</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onDiscard}>Discard</button>
      </div>
    </section>
  );
}
