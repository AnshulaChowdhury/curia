// Splitting one transaction across categories (ADR-093): a row per part, each a category and an amount in dollars or a
// percentage, with what is left to assign. Only whole cents are sent: percentages become cents here, the last part taking
// what rounding leaves. The server checks again that the parts add up. Payee and notes are rendered as text only.

import { useState } from 'react';
import { SearchSelect } from './SearchSelect.js';
import {
  MAX_SPLIT_PARTS, centsByPercent, centsToDollarInput, displayName, formatCents, parseDollarsToCents, parsePercent,
  type BudgetCategory, type BudgetTxn, type SplitPart,
} from './budget-utils.js';

export type Mode = 'amount' | 'percent';
export interface Row { key: number; categoryId: string | null; value: string; note: string }

let nextKey = 0;
const row = (over: Partial<Row> = {}): Row => ({ key: nextKey++, categoryId: null, value: '', note: '', ...over });

/** A percentage of the total, as typed: two decimals at most, no trailing zeros. */
const percentText = (cents: number, total: number): string => String(Math.round((cents / total) * 10000) / 100);

/**
 * What the rows come to: each part's cents (null where not readable); what is left to assign, in cents or hundredths of a
 * percent (null until every part is readable); and a problem other than that which stops saving. Saving needs no problem
 * and nothing left.
 */
export function readSplit(rows: Row[], mode: Mode, totalCents: number): { cents: Array<number | null>; left: number | null; problem: string | null } {
  let cents: Array<number | null>;
  let left: number | null = null;
  if (mode === 'amount') {
    cents = rows.map(r => { const c = parseDollarsToCents(r.value); return c === null || c === 0 ? null : c; });
    if (cents.every(c => c !== null)) left = totalCents - cents.reduce<number>((n, c) => n + c!, 0);
  } else {
    const hundredths = rows.map(r => parsePercent(r.value));
    const all = hundredths.every(h => h !== null) ? centsByPercent(totalCents, hundredths as number[]) : null;
    // Until they add up to 100%, show each part rounded on its own.
    cents = all ?? hundredths.map(h => (h === null ? null : Math.round((totalCents * h) / 10000)));
    if (hundredths.every(h => h !== null)) left = 10000 - (hundredths as number[]).reduce((n, h) => n + h, 0);
  }
  const ids = rows.map(r => r.categoryId);
  let problem: string | null = null;
  if (ids.some(id => id === null)) problem = 'Choose a category for every part.';
  else if (new Set(ids).size !== ids.length) problem = 'Each category can be used once.';
  else if (cents.some(c => c === null)) problem = mode === 'amount' ? 'Give every part an amount above zero.' : 'Give every part a percentage above zero.';
  else if (left === 0 && cents.some(c => c! <= 0)) problem = 'A part rounds to nothing: give it more.';
  return { cents, left, problem };
}

export function SplitEditor({ txn, categories, busy, onSplit, onCancel }: {
  txn: BudgetTxn;
  /** The open categories. */
  categories: BudgetCategory[];
  busy: boolean;
  onSplit: (parts: SplitPart[]) => void;
  onCancel: () => void;
}) {
  const total = Math.abs(txn.amountCents);
  const sign = txn.amountCents < 0 ? -1 : 1;
  const open = categories.filter(c => !c.archived);
  const [mode, setMode] = useState<Mode>('amount');
  const [rows, setRows] = useState<Row[]>(() => (txn.split && txn.split.length > 1
    ? txn.split.map(p => row({ categoryId: open.some(c => c.id === p.categoryId) ? p.categoryId : null, value: centsToDollarInput(p.amountCents), note: p.note }))
    : [row({ categoryId: open.some(c => c.id === txn.categoryId) ? txn.categoryId : null }), row()]));
  const who = txn.payee || txn.description;
  const { cents, left, problem } = readSplit(rows, mode, total);
  const nameOf = (id: string | null) => { const c = open.find(x => x.id === id); return c ? displayName(c) : ''; };
  const change = (key: number, over: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...over } : r)));

  /** Puts what no other part has into this one. */
  function rest(key: number) {
    if (mode === 'amount') {
      const others = rows.filter(r => r.key !== key).reduce((n, r) => n + (parseDollarsToCents(r.value) ?? 0), 0);
      if (total - others > 0) change(key, { value: centsToDollarInput(total - others) });
    } else {
      const others = rows.filter(r => r.key !== key).reduce((n, r) => n + (parsePercent(r.value) ?? 0), 0);
      if (10000 - others > 0) change(key, { value: String((10000 - others) / 100) });
    }
  }

  /** Switching keeps what was typed, converted. */
  function switchTo(next: Mode) {
    if (next === mode) return;
    setRows(rs => rs.map((r, i) => {
      const c = cents[i];
      if (c === null || c === undefined) return { ...r, value: '' };
      return { ...r, value: next === 'percent' ? percentText(c, total) : centsToDollarInput(c) };
    }));
    setMode(next);
  }

  const leftText = left === null ? null
    : mode === 'amount' ? (left > 0 ? `${formatCents(left)} left to assign` : left < 0 ? `${formatCents(-left)} more than the amount` : 'All assigned')
      : left > 0 ? `${left / 100}% left to assign` : left < 0 ? `${-left / 100}% more than 100%` : 'All assigned';

  return (
    <div className="bud-txsplit" role="group" aria-label={`Split ${who} on ${txn.date}`}>
      <div className="bud-txsplit-head">
        <span>Split {formatCents(txn.amountCents)}</span>
        <label className="bud-field bud-txsplit-mode">
          <span>By</span>
          <select className="bud-input" aria-label={`Split ${who} by`} value={mode} disabled={busy} onChange={e => switchTo(e.target.value as Mode)}>
            <option value="amount">Amount</option>
            <option value="percent">Percent</option>
          </select>
        </label>
      </div>
      <ol className="bud-txsplit-rows">
        {rows.map((r, i) => (
          <li key={r.key} className="bud-txsplit-row">
            <SearchSelect className="bud-input bud-pick-category" name={`Category of part ${i + 1}`} options={open} value={r.categoryId}
              shown={nameOf(r.categoryId)} placeholder="Category…" empty="No category matches" disabled={busy}
              onChoose={id => change(r.key, { categoryId: id })} />
            <input className="bud-input bud-txsplit-value" inputMode="decimal" aria-label={`${mode === 'amount' ? 'Amount' : 'Percent'} of part ${i + 1}`}
              placeholder={mode === 'amount' ? '0.00' : '%'} value={r.value} disabled={busy} onChange={e => change(r.key, { value: e.target.value })} />
            {mode === 'percent' && cents[i] != null && <span className="bud-hint bud-txsplit-cents">{formatCents(cents[i]!)}</span>}
            <input className="bud-input bud-txsplit-note" aria-label={`Note on part ${i + 1}`} placeholder="Note (optional)" maxLength={200}
              value={r.note} disabled={busy} onChange={e => change(r.key, { note: e.target.value })} />
            {left !== 0 && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Put what is left in part ${i + 1}`} onClick={() => rest(r.key)}>Rest</button>
            )}
            {rows.length > 2 && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Remove part ${i + 1}`}
                onClick={() => setRows(rs => rs.filter(x => x.key !== r.key))}>×</button>
            )}
          </li>
        ))}
      </ol>
      {leftText && <p className={`bud-hint${left === 0 ? '' : ' bud-txsplit-left'}`} role="status">{leftText}</p>}
      {problem && <p className="bud-hint">{problem}</p>}
      <div className="bud-pick">
        {rows.length < MAX_SPLIT_PARTS && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setRows(rs => [...rs, row()])}>Add part</button>
        )}
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || problem !== null || left !== 0}
          onClick={() => onSplit(rows.map((r, i) => ({ categoryId: r.categoryId!, amountCents: sign * cents[i]!, note: r.note.trim() })))}>Save split</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
