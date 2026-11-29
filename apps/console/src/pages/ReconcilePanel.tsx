// Reconciliation: the transactions that still need a category, or a guess approved. Shown on the Budgets tab. Approving
// can remember the choice as a rule for the merchant, so the next one is categorised on arrival.

import { useState } from 'react';
import { MonthPicker } from './MonthPicker.js';
import { SearchSelect } from './SearchSelect.js';
import { displayName, formatCents, formatMonth, type Approval, type BudgetCategory, type BudgetTxn } from './budget-utils.js';

/** How many transactions to list at once; more appear as these are categorised. */
const REVIEW_SHOWN = 50;
/** The most the server returns at once. */
const REVIEW_LIMIT = 500;

/** Transactions waiting for a category. Payee and description are bank text and are rendered as text only. */
export function ReviewList({ txns, categories, busy, onCategorise, onApprove }: {
  txns: BudgetTxn[];
  categories: BudgetCategory[];
  busy: boolean;
  onCategorise: (id: string, categoryId: string, remember: boolean) => void;
  /** Approves several guesses at once. */
  onApprove?: (items: Approval[]) => void;
}) {
  // Where the owner's choice differs from the suggested one.
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const remember = (t: BudgetTxn) => chosen[t.id] ?? t.remember ?? false;
  const shown = txns.slice(0, REVIEW_SHOWN);
  const open = categories.filter(c => !c.archived);
  const chosenName = (id: string | null) => { const c = categories.find(x => x.id === id); return c ? displayName(c) : ''; };
  // A guess may still point at a category that has since been archived: show it, but it cannot be chosen again.
  const closedFor = (t: BudgetTxn) => categories.find(c => c.id === t.categoryId && c.archived);
  const guesses = shown.flatMap(t => (t.source === 'agent_guess' && t.categoryId && !closedFor(t) ? [{ id: t.id, categoryId: t.categoryId, remember: remember(t) }] : []));
  return (
    <>
      {onApprove && guesses.length > 1 && (
        <button type="button" className="btn btn-secondary btn-sm bud-approve-all" disabled={busy} onClick={() => onApprove(guesses)}>
          Approve all {guesses.length} guesses shown
        </button>
      )}
      <table className="bud-table bud-review">
        <thead>
          <tr><th scope="col">Date</th><th scope="col">Payee</th><th scope="col" className="bud-right">Amount</th><th scope="col">Category</th></tr>
        </thead>
        <tbody>
          {shown.map(t => {
            const closed = closedFor(t);
            const who = t.payee || t.description;
            return (
              <tr key={t.id}>
                <td>{t.date}</td>
                <td>{who}<div className="bud-hint">{t.account}</div></td>
                <td className="bud-right">{formatCents(t.amountCents)}</td>
                <td><div className="bud-pick">
                  <SearchSelect
                    className="bud-input bud-pick-category"
                    name={`Category for ${who} on ${t.date}`}
                    options={open}
                    value={t.categoryId}
                    shown={chosenName(t.categoryId)}
                    placeholder="Choose…"
                    empty="No category matches"
                    disabled={busy}
                    onChoose={categoryId => onCategorise(t.id, categoryId, remember(t))}
                  />
                  {t.source === 'agent_guess' && <span className="bud-chip">AI suggestion</span>}
                  {t.source === 'agent_guess' && t.categoryId && !closed && (
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onCategorise(t.id, t.categoryId!, remember(t))}>Confirm guess</button>
                  )}
                  <label className="bud-remember">
                    <input type="checkbox" checked={remember(t)} disabled={busy} aria-label={`Remember the category for ${who}`}
                      onChange={e => setChosen({ ...chosen, [t.id]: e.target.checked })} />
                    <span>Remember</span>
                  </label>
                </div></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

export function ReconcileSection({ month, allMonths = false, data, busy, suggesting = false, error, notice, onMonth, onAllMonths, onSuggest, onCategorise, onApprove }: {
  month: string;
  /** Every month's waiting transactions, not only the chosen month's. */
  allMonths?: boolean;
  /** Null while what was asked for is still loading. */
  data: { categories: BudgetCategory[]; review: BudgetTxn[] } | null;
  busy: boolean;
  error: string | null;
  /** The AI is being asked. */
  suggesting?: boolean;
  onSuggest?: () => void;
  /** What the last approval or request for suggestions did. */
  notice?: string | null;
  onMonth: (month: string) => void;
  onAllMonths?: (all: boolean) => void;
  onCategorise: (id: string, categoryId: string, remember: boolean) => void;
  onApprove?: (items: Approval[]) => void;
}) {
  const waiting = data?.review.length ?? 0;
  return (
    <section className="dash-card" aria-labelledby="bud-needs-h">
      <div className="dash-card-head">
        <h2 id="bud-needs-h" className="dash-card-title">
          Needs a category{waiting > 0 && <> <span className="dash-count">{waiting}{waiting >= REVIEW_LIMIT ? '+' : ''}</span></>}
        </h2>
        <div className="bud-review-when">
          {onAllMonths && (
            <label className="bud-remember">
              <input type="checkbox" checked={allMonths} onChange={e => onAllMonths(e.target.checked)} />
              <span>All months</span>
            </label>
          )}
          {!allMonths && <MonthPicker month={month} onMonth={onMonth} />}
          {onSuggest && (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onSuggest}>{suggesting ? 'Asking the AI…' : 'Categorize with AI'}</button>
          )}
        </div>
      </div>
      <p className="bud-hint">With “Remember” ticked, your choice is saved to the <a href="/budget/rules">rules</a> and used for that merchant from now on.
        The AI looks only at what no rule matches, and its suggestions count towards spending until you change them.</p>
      {error && <p className="bud-error" role="alert">{error}</p>}
      {notice && <p className="bud-ok" role="status">{notice}</p>}
      {!data ? <p className="bud-hint" role="status">Loading…</p>
        : data.review.length === 0 ? <p className="bud-hint">Nothing to categorise{allMonths ? '' : ` in ${formatMonth(month)}`}.</p>
          : data.categories.every(c => c.archived) ? <p className="bud-hint">Add a category on the <a href="/budget/budgets">Budgets</a> tab, then assign these here.</p>
            : <div className="bud-table-wrap bud-review-scroll"><ReviewList txns={data.review} categories={data.categories} busy={busy} onCategorise={onCategorise} onApprove={onApprove} /></div>}
    </section>
  );
}
