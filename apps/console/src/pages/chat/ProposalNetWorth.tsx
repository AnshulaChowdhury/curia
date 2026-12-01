// Where net worth heads, under a table of months: if the proposal on the card is approved, or, on the Budgets page, if
// the budget holds. A line above the table and rows pinned under it. All the figures come from the server, which
// works them out again each time an edit is saved.

import { formatCents, formatMonth } from '../budget-utils.js';
import type { CurrentMonth, Projection } from './proposal-client.js';

/** Why this month's figure may be off: what has not been imported or categorised still counts as to come. */
function doubleCountNote({ transactions, uncategorised }: CurrentMonth): string {
  if (transactions === 0) return ' No transactions for this month yet, so its whole budget counts as still to come.';
  if (uncategorised === 0) return '';
  return ` ${uncategorised} transaction${uncategorised === 1 ? '' : 's'} this month ${uncategorised === 1 ? 'has' : 'have'} no category, so amounts may be counted twice.`;
}

export function NetWorthNote({ projection, asBudgeted = false }: {
  projection: Projection | null;
  /** The figures are for the budget as it stands, not for changes waiting to be approved. */
  asBudgeted?: boolean;
}) {
  if (!projection) return null;
  const { today, leftOut, thisMonth, months } = projection;
  const end = months.at(-1) ?? thisMonth;
  return (
    <div className="chat-proposal-worth" role="status">
      <p>
        {today && end?.netWorthCents != null
          ? <>Net worth today <strong>{formatCents(today.netWorthCents)}</strong>, projected <strong>{formatCents(end.netWorthCents)}</strong> by the end of {formatMonth(end.month)}.</>
          : end ? <>Add balances on the budget Overview to see net worth. This budget changes it by <strong>{formatCents(end.changeCents)}</strong> by the end of {formatMonth(end.month)}.</> : null}
      </p>
      <p className="bud-hint">
        {asBudgeted ? 'If the budget holds' : 'If approved'}: {thisMonth
          ? 'this month starts at today’s net worth and adds only budgeted income not yet received, less budget not yet spent. Each later month adds income minus expenses.'
          : 'today’s balances plus income minus expenses.'} Savings and debt paydown are kept. No interest or growth.
        {thisMonth ? doubleCountNote(thisMonth) : ''}
        {today && leftOut > 0 ? ` ${leftOut} account${leftOut === 1 ? '' : 's'} with no CAD balance left out.` : ''}
      </p>
    </div>
  );
}

/** Table rows under the categories, lined up with the month columns. A month that is not projected shows a dash. */
export function netWorthRows(projection: Projection | null, months: string[], format: (cents: number) => string = formatCents,
  columnClass: (month: string) => string = () => '') {
  if (!projection || (projection.months.length === 0 && !projection.thisMonth)) return null;
  const at = new Map(projection.months.map(m => [m.month, m]));
  const current = projection.thisMonth;
  const known = projection.today !== null;
  const cell = (month: string, cents: number | null | undefined, title?: string) => (
    <td key={month} className={`bud-right${columnClass(month)}`} title={title}>{cents === null || cents === undefined ? '—' : format(cents)}</td>
  );
  /** This month's figures cover only what is still to come, so that it opens with today's net worth. */
  const of = (month: string) => (current?.month === month ? current : at.get(month));
  const change = (month: string) => { const p = of(month); return p ? p.incomeCents - p.expenseCents : null; };
  /** What the month ends at, less what it adds: today's net worth for this month, the month before's end after it. */
  const opening = (month: string) => { const end = of(month)?.netWorthCents; const added = change(month); return end == null || added === null ? null : end - added; };
  const stillToCome = (month: string) => (current?.month === month
    ? `Still to come this month: ${formatCents(current.incomeCents)} in, ${formatCents(current.expenseCents)} out` : undefined);
  return (
    <tfoot>
      {known && (
        <tr>
          <th scope="row">Net worth at beginning of month</th>
          {months.map(m => cell(m, opening(m), current?.month === m ? 'Net worth today' : undefined))}
        </tr>
      )}
      <tr>
        <th scope="row">Income less expenses</th>
        {months.map(m => cell(m, change(m), stillToCome(m)))}
      </tr>
      <tr>
        <th scope="row">{known ? 'Net worth at month end' : 'Change from today'}</th>
        {months.map(m => cell(m, known ? of(m)?.netWorthCents : of(m)?.changeCents))}
      </tr>
    </tfoot>
  );
}
