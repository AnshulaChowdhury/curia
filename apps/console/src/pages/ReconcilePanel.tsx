// Reconciliation: the transactions that still need a category, or a guess approved, on the Categorize tab. Approving can
// remember the choice as a rule for the merchant, so the next one is categorised on arrival. A transaction can instead be
// labelled a transfer between the owner's accounts, or split across categories (ADR-093), and the same tab can list every
// transaction of a month.

import { useState } from 'react';
import { MonthPicker } from './MonthPicker.js';
import { SearchSelect } from './SearchSelect.js';
import { TransferPicker, sideText, transferText } from './TransferPicker.js';
import { SplitEditor } from './SplitEditor.js';
import {
  displayName, formatCents, formatMonth, type Approval, type BudgetCategory, type BudgetTxn, type SplitPart, type TransferChoice,
  type TransferSide, type TransferSuggestion,
} from './budget-utils.js';

/** How many transactions waiting for a category to list at once; more appear as these are categorised. */
const REVIEW_SHOWN = 50;
/** The most the server returns at once. */
const REVIEW_LIMIT = 500;

/** The entry in the category box that labels a transfer instead. */
const TRANSFER = 'transfer';
/** The entry in the category box that splits the transaction across categories instead. */
const SPLIT = 'split';

/** What splitting needs; without it the list only categorises. */
export interface Splits {
  onSplit: (id: string, parts: SplitPart[]) => void;
  onUnsplit: (id: string) => void;
}

/** What labelling transfers needs; without it the list only categorises. */
export interface Transfers {
  accounts: string[];
  suggestions: TransferSuggestion[];
  loadMatches: (id: string, account: string) => Promise<TransferSide[]>;
  onLabel: (id: string, choice: TransferChoice) => void;
  onRemove: (id: string) => void;
  /** Labels suggested ones. */
  onConfirm: (items: Array<{ id: string } & TransferChoice>) => void;
}

const asItem = (s: TransferSuggestion) => ({ id: s.transactionId, account: s.account, peerId: s.peer?.id ?? null });

/** Transactions waiting for a category. Payee and description are bank text and are rendered as text only. */
export function ReviewList({ txns, categories, busy, onCategorise, onApprove, transfers, splits, showAll = false }: {
  txns: BudgetTxn[];
  categories: BudgetCategory[];
  busy: boolean;
  onCategorise: (id: string, categoryId: string, remember: boolean) => void;
  /** Approves several guesses at once. */
  onApprove?: (items: Approval[]) => void;
  transfers?: Transfers;
  splits?: Splits;
  /** Every transaction given, not only the first few waiting. */
  showAll?: boolean;
}) {
  // Where the owner's choice differs from the suggested one.
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const remember = (t: BudgetTxn) => chosen[t.id] ?? t.remember ?? false;
  /** The row whose transfer is being chosen. */
  const [labelling, setLabelling] = useState<string | null>(null);
  /** The row being split. */
  const [splitting, setSplitting] = useState<string | null>(null);
  const shown = txns.slice(0, showAll ? REVIEW_LIMIT : REVIEW_SHOWN);
  const open = categories.filter(c => !c.archived);
  const chosenName = (id: string | null) => { const c = categories.find(x => x.id === id); return c ? displayName(c) : ''; };
  // A guess may still point at a category that has since been archived: show it, but it cannot be chosen again.
  const closedFor = (t: BudgetTxn) => categories.find(c => c.id === t.categoryId && c.archived);
  const suggested = new Map((transfers?.suggestions ?? []).map(s => [s.transactionId, s]));
  const suggestionFor = (t: BudgetTxn) => (t.transfer ? undefined : suggested.get(t.id));
  // A guess that looks like a transfer is looked at on its own, not approved with the rest.
  const guesses = shown.flatMap(t => (t.source === 'agent_guess' && t.categoryId && !closedFor(t) && !suggestionFor(t)
    ? [{ id: t.id, categoryId: t.categoryId, remember: remember(t) }] : []));
  // The two sides of one transfer are one thing to confirm.
  const likely = shown.reduce<TransferSuggestion[]>((all, t) => {
    const s = suggestionFor(t);
    return s && !all.some(x => x.peer?.id === s.transactionId) ? [...all, s] : all;
  }, []);
  const options = [...(splits ? [{ id: SPLIT, name: 'Split…' }] : []), ...(transfers ? [{ id: TRANSFER, name: 'Transfer…' }] : []), ...open];
  const choose = (t: BudgetTxn, id: string) => {
    if (id === TRANSFER && transfers) { setSplitting(null); setLabelling(t.id); } else if (id === SPLIT && splits) { setLabelling(null); setSplitting(t.id); } else onCategorise(t.id, id, !t.transfer && !t.split && remember(t));
  };
  return (
    <>
      {onApprove && guesses.length > 1 && (
        <button type="button" className="btn btn-secondary btn-sm bud-approve-all" disabled={busy} onClick={() => onApprove(guesses)}>
          Approve all {guesses.length} guesses shown
        </button>
      )}
      {transfers && likely.length > 1 && (
        <button type="button" className="btn btn-secondary btn-sm bud-approve-all" disabled={busy} onClick={() => transfers.onConfirm(likely.map(asItem))}>
          Confirm all {likely.length} transfers shown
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
            const suggestion = suggestionFor(t);
            return (
              <tr key={t.id}>
                <td>{t.date}</td>
                <td>{who}<div className="bud-hint">{t.account}</div></td>
                <td className="bud-right">{formatCents(t.amountCents)}</td>
                <td>{transfers && labelling === t.id ? (
                  <TransferPicker txn={t} accounts={transfers.accounts} loadMatches={transfers.loadMatches} busy={busy}
                    onLabel={choice => { setLabelling(null); transfers.onLabel(t.id, choice); }} onCancel={() => setLabelling(null)} />
                ) : splits && splitting === t.id ? (
                  <SplitEditor txn={t} categories={categories} busy={busy}
                    onSplit={parts => { setSplitting(null); splits.onSplit(t.id, parts); }} onCancel={() => setSplitting(null)} />
                ) : (<>{t.split && t.split.length > 0 && (
                  <div className="bud-txsplit-shown">
                    <div className="bud-pick">
                      <span className="bud-chip">Split · {t.split.length} categories</span>
                      {splits && (
                        <>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setLabelling(null); setSplitting(t.id); }}
                            aria-label={`Edit the split of ${who} on ${t.date}`}>Edit split</button>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => splits.onUnsplit(t.id)}
                            aria-label={`Unsplit ${who} on ${t.date}`}>Unsplit</button>
                        </>
                      )}
                    </div>
                    <ul className="bud-txsplit-parts">
                      {t.split.map(p => (
                        <li key={p.categoryId}>
                          <span>{chosenName(p.categoryId) || 'Unknown category'}</span>
                          <span className="bud-right">{formatCents(p.amountCents)}</span>
                          {p.note && <span className="bud-hint">{p.note}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}<div className="bud-pick">
                  {t.transfer && (
                    <>
                      <span className="bud-chip">{transferText(t.amountCents, t.transfer.account)}</span>
                      {transfers && (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => transfers.onRemove(t.id)}
                          aria-label={`Remove the transfer label from ${who} on ${t.date}`}>Remove</button>
                      )}
                    </>
                  )}
                  <SearchSelect
                    className="bud-input bud-pick-category"
                    name={`Category for ${who} on ${t.date}`}
                    options={options}
                    value={t.categoryId}
                    shown={chosenName(t.categoryId)}
                    placeholder={t.transfer || t.split ? 'Change to…' : 'Choose…'}
                    empty="No category matches"
                    disabled={busy}
                    onChoose={id => choose(t, id)}
                  />
                  {t.source === 'agent_guess' && <span className="bud-chip">AI suggestion</span>}
                  {t.source === 'agent_guess' && t.categoryId && !closed && (
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onCategorise(t.id, t.categoryId!, remember(t))}>Confirm guess</button>
                  )}
                  {!t.transfer && !t.split && (
                    <label className="bud-remember">
                      <input type="checkbox" checked={remember(t)} disabled={busy} aria-label={`Remember the category for ${who}`}
                        onChange={e => setChosen({ ...chosen, [t.id]: e.target.checked })} />
                      <span>Remember</span>
                    </label>
                  )}
                </div>
                {transfers && suggestion && (
                  <div className="bud-pick bud-suggest">
                    <span className="bud-hint">
                      {transferText(t.amountCents, suggestion.account)}?{suggestion.peer ? ` Matches ${sideText(suggestion.peer)}.` : ' As before for this payee.'}
                    </span>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => transfers.onConfirm([asItem(suggestion)])}
                      aria-label={`Confirm the transfer for ${who} on ${t.date}`}>Confirm</button>
                  </div>
                )}
                </>)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

export function ReconcileSection({
  month, allMonths = false, everything = false, data, busy, suggesting = false, error, notice, onMonth, onAllMonths, onEverything, onSuggest,
  onCategorise, onApprove, transfers, splits,
}: {
  month: string;
  /** Every month's waiting transactions, not only the chosen month's. */
  allMonths?: boolean;
  /** Every transaction of the month, settled ones too. */
  everything?: boolean;
  onEverything?: (everything: boolean) => void;
  transfers?: Transfers;
  splits?: Splits;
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
          {everything ? 'All transactions' : 'Needs a category'}{waiting > 0 && <> <span className="dash-count">{waiting}{waiting >= REVIEW_LIMIT ? '+' : ''}</span></>}
        </h2>
        <div className="bud-review-when">
          {onEverything && (
            <label className="bud-remember">
              <input type="checkbox" checked={everything} onChange={e => onEverything(e.target.checked)} />
              <span>All transactions</span>
            </label>
          )}
          {onAllMonths && !everything && (
            <label className="bud-remember">
              <input type="checkbox" checked={allMonths} onChange={e => onAllMonths(e.target.checked)} />
              <span>All months</span>
            </label>
          )}
          {(!allMonths || everything) && <MonthPicker month={month} onMonth={onMonth} />}
          {onSuggest && !everything && (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={onSuggest}>{suggesting ? 'Asking the AI…' : 'Categorize with AI'}</button>
          )}
        </div>
      </div>
      <p className="bud-hint">With “Remember” ticked, your choice is saved to the <a href="/budget/rules">rules</a> and used for that merchant from now on.
        The AI looks only at what no rule matches, and its suggestions count towards spending until you change them.
        Money moved between your own accounts is labelled <b>Transfer</b> from the category box, and <b>Split</b> divides one
        transaction between categories.</p>
      {error && <p className="bud-error" role="alert">{error}</p>}
      {notice && <p className="bud-ok" role="status">{notice}</p>}
      {!data ? <p className="bud-hint" role="status">Loading…</p>
        : data.review.length === 0 ? <p className="bud-hint">{everything ? `No transactions in ${formatMonth(month)}.` : `Nothing to categorise${allMonths ? '' : ` in ${formatMonth(month)}`}.`}</p>
          : data.categories.every(c => c.archived) ? <p className="bud-hint">Add a category on the <a href="/budget/categories">Categories</a> tab, then assign these here.</p>
            : <div className="bud-table-wrap bud-review-scroll"><ReviewList txns={data.review} categories={data.categories} busy={busy} onCategorise={onCategorise} onApprove={onApprove} transfers={transfers} splits={splits} showAll={everything} /></div>}
    </section>
  );
}
