// The whole budget month by month as a dense table: a column per month and, for income, expenses and savings, a total row
// that heads its categories and folds them away. Net worth sits underneath if the budget holds. Category names and month
// headings stay put while it scrolls. Each
// amount saves as it is edited (empty goes back to the category's usual monthly amount), and the selected one can be
// copied to every later month. Category names, month headings and amounts can carry comments. Filtered to some labels,
// it shows and adds up only their categories.

import { useEffect, useRef, useState } from 'react';
import { formatAmount, formatCents, formatMonth, formatMonthShort, KIND_LABEL, MAX_GRID_MONTHS, type BudgetComment, type BudgetLabel, type BudgetPlan, type CategoryKind, type CommentPlace, type FullPlan } from './budget-utils.js';
import { CommentButton, CommentDialog, commentsAt, placeName } from './BudgetComments.js';
import { LabelSelect } from './LabelSelect.js';
import { AmountInput } from './AmountInput.js';
import { NetWorthNote, netWorthRows } from './chat/ProposalNetWorth.js';

const ORDER: CategoryKind[] = ['income', 'expense', 'savings'];

const total = (rows: BudgetPlan['categories'], index: number): number => rows.reduce((n, c) => n + (c.amounts[index]?.cents ?? 0), 0);

export interface Selected { categoryId: string; month: string }

/** What copying the selected amount forward would do: null when nothing is selected or the category has gone. */
export function fillTarget(plan: BudgetPlan, selected: Selected | null): { name: string; month: string; cents: number | null; later: string[] } | null {
  const category = plan.categories.find(c => c.categoryId === selected?.categoryId);
  const at = selected ? plan.months.indexOf(selected.month) : -1;
  if (!category || at < 0) return null;
  return { name: category.name, month: plan.months[at]!, cents: category.amounts[at]?.cents ?? null, later: plan.months.slice(at + 1) };
}

/** Copies the selected amount to every later month shown, after saying what it will replace. */
export function FillForward({ plan, selected, saving, onFill }: {
  plan: BudgetPlan; selected: Selected | null; saving: boolean;
  onFill: (categoryId: string, months: string[], cents: number) => void;
}) {
  // Which selection is being confirmed: choosing another amount withdraws the question.
  const [asked, setAsked] = useState<string | null>(null);
  const target = fillTarget(plan, selected);
  const key = selected ? `${selected.categoryId} ${selected.month}` : null;
  const hint = (text: string) => <p className="bud-hint bud-fill">{text}</p>;
  if (!target || !selected) return hint('To copy an amount to all later months, select it first.');
  const { name, month, cents, later } = target;
  if (later.length === 0) return hint(`${formatMonth(month)} is the last month shown.`);
  if (cents === null) return hint(`${name} has no amount in ${formatMonth(month)} to copy.`);
  const count = `${later.length} later month${later.length === 1 ? '' : 's'}`;
  return (
    <div className="bud-actions bud-fill">
      {asked === key ? (
        <>
          <span role="status">Replace {name} in {later.length === 1 ? 'the month' : `all ${later.length} months`} after {formatMonth(month)} with {formatCents(cents)}?</span>
          <button type="button" className="btn btn-primary btn-sm" disabled={saving}
            onClick={() => { setAsked(null); onFill(selected.categoryId, later, cents); }}>Replace</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsked(null)}>Keep</button>
        </>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsked(key)}>
          Copy {name}, {formatCents(cents)}, to the {count}
        </button>
      )}
    </div>
  );
}

/** Which labels' categories the grid shows: any of those pressed, or everything when none is. */
function LabelFilter({ labels, chosen, onChange }: { labels: BudgetLabel[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const button = (key: string, text: string, pressed: boolean, next: string[]) => (
    <button key={key} type="button" className={`btn btn-sm ${pressed ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={pressed} onClick={() => onChange(next)}>{text}</button>
  );
  return (
    <div className="bud-actions bud-labelfilter" role="group" aria-label="Show categories labelled">
      <span className="bud-hint">Show</span>
      {button('all', 'All', chosen.length === 0, [])}
      {labels.map(l => button(l.id, l.name, chosen.includes(l.id), chosen.includes(l.id) ? chosen.filter(id => id !== l.id) : [...chosen, l.id]))}
    </div>
  );
}

/** Income less expenses under a filtered grid, for the months a projection covers. Savings are money kept. */
function filteredFooter(categories: BudgetPlan['categories'], months: string[], future: (month: string) => boolean, column: (month: string) => string) {
  const sum = (kind: CategoryKind, at: number) => total(categories.filter(c => c.kind === kind), at);
  return (
    <tfoot>
      <tr>
        <th scope="row">Income less expenses</th>
        {months.map((m, i) => <td key={m} className={`bud-right${column(m)}`}>{future(m) ? formatAmount(sum('income', i) - sum('expense', i)) : '—'}</td>)}
      </tr>
    </tfoot>
  );
}

export function PlanGrid({ plan, current, saving = false, labels = [], comments, onSet, onType, onLabel, onFill, onAddMonths, onAddComment, onDeleteComment }: {
  plan: BudgetPlan & Partial<Pick<FullPlan, 'projection' | 'truncated'>>;
  /** This month, marked in the headings and scrolled into view. */
  current?: string;
  /** An edit is still being saved. */
  saving?: boolean;
  /** The owner's labels, to put on categories and to filter by. */
  labels?: BudgetLabel[];
  /** The comments on the grid; null when they could not be read. Left out, the grid has no comments at all. */
  comments?: BudgetComment[] | null;
  onSet: (categoryId: string, month: string, cents: number | null) => void;
  onType?: (categoryId: string, kind: CategoryKind) => void;
  onLabel?: (categoryId: string, labelId: string | null) => void;
  onFill?: (categoryId: string, months: string[], cents: number) => void;
  onAddMonths?: (count: number) => void;
  /** Rejects with the reason when the comment was not saved. */
  onAddComment?: (place: CommentPlace, text: string) => Promise<void>;
  onDeleteComment?: (id: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Selected | null>(null);
  /** Sections folded away to their total row. */
  const [folded, setFolded] = useState<CategoryKind[]>([]);
  /** Whether each category shows the pickers for its type and label. */
  const [editing, setEditing] = useState(false);
  /** The place whose comments are open. */
  const [commenting, setCommenting] = useState<CommentPlace | null>(null);
  const [wanted, setWanted] = useState<string[]>([]);
  // A label deleted since it was pressed no longer filters.
  const chosen = wanted.filter(id => labels.some(l => l.id === id));
  const filtered = chosen.length > 0;
  // The one list everything below is drawn and added up from, so nothing hidden is counted or overwritten.
  const categories = filtered ? plan.categories.filter(c => c.labelId && chosen.includes(c.labelId)) : plan.categories;
  const groups = ORDER.map(kind => ({ kind, rows: categories.filter(c => c.kind === kind) })).filter(g => g.rows.length > 0);
  const income = categories.filter(c => c.kind === 'income');
  const out = categories.filter(c => c.kind !== 'income');
  // Shown whenever the whole budget has it, so a label with only expenses reads as the shortfall it is.
  const showLeftOver = plan.categories.some(c => c.kind === 'income') && plan.categories.some(c => c.kind !== 'income');
  const projection = plan.projection ?? null;
  const projected = new Set(projection?.months.map(m => m.month));
  const future = (m: string) => (projection ? projected.has(m) : current !== undefined && m > current);
  const canComment = Boolean(comments && onAddComment && onDeleteComment);
  const names = (place: CommentPlace) => placeName(place, plan.categories);
  /** A heading always offers its comments; an amount shows a mark only once it has some. */
  const commentButton = (place: CommentPlace, heading: boolean) => {
    if (!canComment) return null;
    const count = commentsAt(comments!, place).length;
    return heading || count > 0 ? <CommentButton name={names(place)} count={count} onOpen={() => setCommenting(place)} /> : null;
  };
  // Nothing folded away is copied into or commented on from the buttons above the table.
  const inSight = categories.filter(c => !folded.includes(c.kind));
  const chosenCell = selected && inSight.some(c => c.categoryId === selected.categoryId) && plan.months.includes(selected.month) ? selected : null;
  const column = (m: string) => (current === undefined || m > current ? '' : m === current ? ' is-current' : ' is-past');
  const figures = (cents: (index: number) => number) => plan.months.map((m, i) => <td key={m} className={`bud-right${column(m)}`}>{formatAmount(cents(i))}</td>);
  const gap = <tr className="bud-plan-gap" aria-hidden="true"><td colSpan={plan.months.length + 1} /></tr>;
  const editable = Boolean(onType || (onLabel && labels.length > 0));

  const scroller = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const count = plan.months.length;
  // On arrival this month is brought beside the category names; months added later are scrolled to.
  useEffect(() => {
    const box = scroller.current;
    // With no table (nothing matches a filter), the next one is positioned as on arrival.
    if (!box) { shown.current = 0; return; }
    if (shown.current === 0) {
      const now = box.querySelector<HTMLElement>('thead th.is-current');
      const names = box.querySelector<HTMLElement>('thead th:first-child');
      // Measured as drawn: a pinned cell's offsetLeft is not its distance from the start of the table.
      if (now && names) box.scrollLeft += now.getBoundingClientRect().left - names.getBoundingClientRect().right;
    } else if (count > shown.current) box.scrollLeft = box.scrollWidth;
    shown.current = count;
  }, [count, groups.length]);

  return (
    <section className="dash-card" aria-labelledby="bud-plan-h">
      <div className="dash-card-head">
        <h2 id="bud-plan-h" className="dash-card-title">Budget by month</h2>
        {plan.categories.length > 0 && (editable || onAddMonths) && (
          <div className="bud-plan-tools">
            {editable && (
              <button type="button" className={`btn btn-sm ${editing ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={editing}
                onClick={() => setEditing(e => !e)}>Edit types and labels</button>
            )}
            {onAddMonths && (
              <>
                <button type="button" className="btn btn-secondary btn-sm" disabled={count >= MAX_GRID_MONTHS} onClick={() => onAddMonths(1)}>Add a month</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={count >= MAX_GRID_MONTHS} onClick={() => onAddMonths(12)}>Add a year</button>
              </>
            )}
          </div>
        )}
      </div>
      {plan.truncated && <p className="bud-hint" role="status">The budget is longer than this page shows: {formatMonth(plan.months[0]!)} to {formatMonth(plan.months[count - 1]!)} is shown.</p>}
      {plan.categories.length > 0 && labels.length > 0 && <LabelFilter labels={labels} chosen={chosen} onChange={setWanted} />}
      {plan.categories.length === 0 ? <p className="bud-hint">No categories yet. Add one below, or attach your budget in Chat and ask for categories.</p>
        : groups.length === 0 ? <p className="bud-hint" role="status">No categories have {chosen.length === 1 ? 'that label' : 'those labels'}. Press All, then label some.</p> : (
        <>
          {filtered ? <p className="bud-hint" role="status">Totals count only the labelled categories shown. Net worth is projected for the whole budget only.</p>
            : <NetWorthNote projection={projection} asBudgeted />}
          {comments === null && <p className="bud-hint" role="status">Comments could not be loaded.</p>}
          <div className="bud-selection">
            {onFill && <FillForward plan={{ months: plan.months, categories: inSight }} selected={selected} saving={saving} onFill={onFill} />}
            {/* Always there, so selecting an amount does not move the table under the pointer. */}
            {canComment && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={!chosenCell} onClick={() => setCommenting(chosenCell)}
                aria-label={chosenCell ? `Comment on ${names(chosenCell)}` : undefined}
                title={chosenCell ? `Comment on ${names(chosenCell)}` : 'Select an amount first. Headings have their own comment buttons.'}>
                Comment on selected amount
              </button>
            )}
          </div>
          <div className="bud-plan-scroll" ref={scroller}><table className={`bud-table bud-plan${editing ? ' is-editing' : ''}`}>
            <caption className="bud-sr">Budget by month, in Canadian dollars</caption>
            <thead>
              <tr>
                <th scope="col">Category</th>
                {plan.months.map(m => (
                  <th key={m} scope="col" className={`bud-right${column(m)}`} aria-current={m === current ? 'date' : undefined}>
                    {commentButton({ categoryId: null, month: m }, true)}{formatMonthShort(m)}
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((g, at) => {
              const open = !folded.includes(g.kind);
              return (
                <tbody key={g.kind}>
                  {at > 0 && gap}
                  <tr className="bud-plan-total">
                    <th scope="row">
                      <button type="button" className="bud-plan-fold" aria-expanded={open}
                        aria-label={`${open ? 'Hide' : 'Show'} ${KIND_LABEL[g.kind].toLowerCase()} categories`}
                        onClick={() => setFolded(f => (open ? [...f, g.kind] : f.filter(k => k !== g.kind)))}>
                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d={open ? 'M1 3h8L5 8z' : 'M3 1l5 4-5 4z'} fill="currentColor" /></svg>
                      </button>
                      Total {KIND_LABEL[g.kind].toLowerCase()}
                    </th>
                    {figures(i => total(g.rows, i))}
                  </tr>
                  {open && g.rows.map(c => (
                    <tr key={c.categoryId}>
                      <th scope="row" className="bud-name">
                        {c.name}{commentButton({ categoryId: c.categoryId, month: null }, true)}
                        {editable && (
                          <span className="bud-plan-pickers">
                            {onType && (
                              <select className="chat-proposal-type" value={c.kind} aria-label={`Type of ${c.name}`}
                                onChange={e => onType(c.categoryId, e.target.value as CategoryKind)}>
                                {ORDER.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                              </select>
                            )}
                            {onLabel && labels.length > 0 && (
                              <LabelSelect className="chat-proposal-type" labels={labels} value={c.labelId ?? null} name={`Label of ${c.name}`}
                                onChange={labelId => onLabel(c.categoryId, labelId)} />
                            )}
                          </span>
                        )}
                      </th>
                      {plan.months.map((m, i) => (
                        <td key={m} className={`bud-right bud-plan-cell${column(m)}`} onFocus={() => setSelected({ categoryId: c.categoryId, month: m })}>
                          {commentButton({ categoryId: c.categoryId, month: m }, false)}
                          <AmountInput label={`${c.name}, ${formatMonth(m)}`} cents={c.amounts[i]?.cents ?? null} format={formatAmount} onSet={cents => onSet(c.categoryId, m, cents)} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              );
            })}
            {showLeftOver && (
              <tbody>
                {gap}
                <tr className="bud-plan-total">
                  <th scope="row">Left over</th>
                  {figures(i => total(income, i) - total(out, i))}
                </tr>
              </tbody>
            )}
            {filtered ? filteredFooter(categories, plan.months, future, column) : netWorthRows(projection, plan.months, formatAmount, column)}
          </table></div>
        </>
      )}
      {canComment && commenting && (
        <CommentDialog key={`${commenting.categoryId} ${commenting.month}`} name={names(commenting)} comments={commentsAt(comments!, commenting)}
          onAdd={text => onAddComment!({ categoryId: commenting.categoryId, month: commenting.month }, text)} onDelete={onDeleteComment!} onClose={() => setCommenting(null)} />
      )}
    </section>
  );
}
