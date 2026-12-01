// What can be done with a category: Edit, then Delete (empty) or Archive (used), each confirmed in place.

import type { BudgetCategory } from './budget-utils.js';

export function RetireActions({ c, confirming, editing, onAsk, onKeep, onConfirm, onEdit }: {
  c: BudgetCategory; confirming: boolean; onAsk: () => void; onKeep: () => void; onConfirm: () => void; onEdit?: () => void;
  /** The edit form is open under the row. */
  editing?: boolean;
}) {
  const used = c.transactionCount > 0;
  const verb = used ? 'Archive' : 'Delete';
  return (
    <div className="bud-row-actions">
      {confirming ? (
        <>
          <span>
            {verb} {c.name}?{used ? ` Its ${c.transactionCount} transaction${c.transactionCount === 1 ? ' keeps' : 's keep'} it; nothing new can be added.` : ' Its monthly amounts and comments are deleted too.'}
          </span>
          <button type="button" className="btn btn-danger btn-sm" onClick={onConfirm}>{verb}</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onKeep}>Keep</button>
        </>
      ) : (
        <>
          {onEdit && <button type="button" className="btn btn-secondary btn-sm" onClick={onEdit} aria-label={`Edit ${c.name}`} aria-expanded={editing}>Edit</button>}
          <button type="button" className="btn btn-secondary btn-sm" onClick={onAsk} aria-label={`${verb} ${c.name}`}>{verb}</button>
        </>
      )}
    </div>
  );
}
