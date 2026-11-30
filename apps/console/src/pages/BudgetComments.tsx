// Comments on the month grid: the button that marks them and the box that shows, adds and deletes them. Comment text is
// only ever rendered as text.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { formatMonth, MAX_COMMENT_LENGTH, type BudgetComment, type CommentPlace } from './budget-utils.js';

export const commentsAt = (comments: BudgetComment[], place: CommentPlace): BudgetComment[] =>
  comments.filter(c => c.categoryId === place.categoryId && c.month === place.month);

/** What a place is called: "Groceries", "November 2026", or "Groceries, November 2026". */
export function placeName(place: CommentPlace, categories: Array<{ categoryId: string; name: string }>): string {
  const category = place.categoryId === null ? null : (categories.find(c => c.categoryId === place.categoryId)?.name ?? 'a category');
  return [category, place.month === null ? null : formatMonth(place.month)].filter(Boolean).join(', ');
}

export function CommentButton({ name, count, onOpen }: { name: string; count: number; onOpen: () => void }) {
  const label = count === 0 ? `Add a comment on ${name}` : `${count} comment${count === 1 ? '' : 's'} on ${name}`;
  return (
    <button type="button" className={`bud-comment-btn${count > 0 ? ' has-comments' : ''}`} aria-label={label} title={label} onClick={onOpen}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill={count > 0 ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      {count > 1 && <span aria-hidden="true">{count}</span>}
    </button>
  );
}

const when = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const reason = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

export function CommentDialog({ name, comments, onAdd, onDelete, onClose }: {
  name: string;
  comments: BudgetComment[];
  onAdd: (text: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The comment whose deletion is being confirmed. */
  const [confirming, setConfirming] = useState<string | null>(null);

  // A modal dialog keeps the keyboard inside it, closes on Escape and gives focus back afterwards.
  useEffect(() => { if (box.current && !box.current.open) box.current.showModal(); }, []);

  /** True when the change was saved. */
  async function run(change: () => Promise<void>, failed: string): Promise<boolean> {
    setBusy(true); setError(null);
    try {
      await change();
      setBusy(false);
      // The button just pressed is disabled or gone: the cursor returns to the box rather than being lost.
      field.current?.focus();
      return true;
    } catch (err) {
      console.error('budget comment change failed', err);
      setError(`${failed} ${reason(err)}`);
      setBusy(false);
      return false;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    if (await run(() => onAdd(text.trim()), 'The comment was not saved.')) setText('');
  }

  return (
    <dialog ref={box} className="bud-comment-box" aria-labelledby="bud-comment-h" onClose={onClose}>
      <div className="bud-comment-head">
        <h3 id="bud-comment-h" className="dash-card-title">Comments: {name}</h3>
        {/* Closed through the dialog, so focus goes back to where it was; its close event then calls onClose. */}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => box.current?.close()}>Close</button>
      </div>
      {comments.length === 0 ? <p className="bud-hint">No comments yet.</p> : (
        <ul className="bud-comment-list">
          {comments.map(c => (
            <li key={c.id}>
              <p className="bud-comment-text">{c.text}</p>
              <div className="bud-comment-meta">
                <span className="bud-hint">{c.author === 'assistant' ? 'Assistant' : 'You'} · {when(c.createdAt)}</span>
                {confirming === c.id ? (
                  <span className="bud-row">
                    <button type="button" className="btn btn-danger btn-sm" disabled={busy}
                      onClick={() => { setConfirming(null); void run(() => onDelete(c.id), 'The comment was not deleted.'); }}>Delete it</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(null)}>Keep</button>
                  </span>
                ) : (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirming(c.id)}
                    aria-label={`Delete the comment “${c.text.slice(0, 60)}”`}>Delete</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <form className="bud-comment-form" onSubmit={e => void submit(e)}>
        <textarea ref={field} className="bud-input" value={text} maxLength={MAX_COMMENT_LENGTH} rows={3} aria-label={`New comment on ${name}`}
          placeholder="Add a comment" autoFocus onChange={e => setText(e.target.value)} />
        {error && <p className="bud-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Add comment'}</button>
      </form>
    </dialog>
  );
}
