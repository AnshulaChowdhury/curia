// A category's name, type, usual amount and rollover: the form for adding one, and for editing one under its row.

import { useId, useState, type FormEvent } from 'react';
import { validateDraft, type BudgetCategory, type CategoryDraft, type CategoryKind } from './budget-utils.js';

export type ValidCategory = NonNullable<ReturnType<typeof validateDraft>['value']>;

export const EMPTY_CATEGORY: CategoryDraft = { name: '', kind: 'expense', amount: '', rollover: false };

export function CategoryForm({ initial = EMPTY_CATEGORY, categories, editingId = null, submitLabel, onSave, onCancel }: {
  initial?: CategoryDraft;
  /** The categories in use, to refuse a name already taken. */
  categories: BudgetCategory[];
  editingId?: string | null;
  submitLabel: string;
  /** Resolves to what went wrong, or null when saved. */
  onSave: (value: ValidCategory) => Promise<string | null>;
  /** Given when editing: closes the form. The name box then takes the cursor on opening. */
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<CategoryDraft>(initial);
  const [errors, setErrors] = useState<{ name?: string; amount?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const result = validateDraft(draft, categories, editingId);
    setErrors(result.errors);
    if (!result.ok || !result.value) return;
    const wrong = await onSave(result.value);
    setFailure(wrong);
    // A form for adding is emptied for the next one; one for editing is closed by the page.
    if (!wrong && !onCancel) setDraft(EMPTY_CATEGORY);
  }

  return (
    <form className="bud-category-form" onSubmit={e => void submit(e)} noValidate
      aria-label={onCancel ? `Edit ${initial.name}` : 'Add a category'}
      onKeyDown={e => { if (e.key === 'Escape') onCancel?.(); }}>
      <div className="bud-form">
        <label className="bud-field">
          <span>Category name</span>
          <input
            className="bud-input"
            type="text"
            placeholder="e.g. Groceries"
            value={draft.name}
            autoFocus={Boolean(onCancel)}
            onChange={e => setDraft({ ...draft, name: e.target.value })}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? `${id}-name` : undefined}
            maxLength={80}
          />
          {errors.name && <span id={`${id}-name`} className="bud-err" role="alert">{errors.name}</span>}
        </label>
        <label className="bud-field">
          <span>Type</span>
          <select className="bud-input" value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value as CategoryKind })}>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="savings">Savings &amp; debt paydown</option>
          </select>
        </label>
        <label className="bud-field">
          <span>Usual monthly amount (CAD, optional)</span>
          <input
            className="bud-input"
            type="text"
            inputMode="decimal"
            placeholder="0.00"
            value={draft.amount}
            onChange={e => setDraft({ ...draft, amount: e.target.value })}
            aria-invalid={errors.amount ? true : undefined}
            aria-describedby={errors.amount ? `${id}-amount` : undefined}
          />
          {errors.amount && <span id={`${id}-amount`} className="bud-err" role="alert">{errors.amount}</span>}
        </label>
        <div className="bud-actions">
          <button type="submit" className="btn btn-primary btn-sm">{submitLabel}</button>
          {onCancel && <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>}
        </div>
      </div>
      <label className="bud-check">
        <input type="checkbox" checked={draft.rollover} onChange={e => setDraft({ ...draft, rollover: e.target.checked })} />
        <span>Carry unspent money into next month (saved, not counted in totals yet)</span>
      </label>
      {failure && <p className="bud-error" role="alert">{failure}</p>}
    </form>
  );
}
