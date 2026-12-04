// The changes to a business's plan that the Project Manager proposes, drawn from what the server stored, not from what
// it said. Nothing is made until the owner presses Apply or replies "yes", and then every ticked change is made or none.
// From attached files (ADR-097): each item shows where its figures came from; where the files disagree the owner
// chooses (nothing is picked for them) before Apply is offered; the files can be kept with the business on their own.

import { useState } from 'react';
import type { ChangeKind, ChangeView, FileKind, Revision, VentureProposal } from './venture-proposal-client.js';

const KIND: Record<ChangeKind, string> = { goal: 'Goal', rock: 'Rock', task: 'Task', todo: 'To-do', issue: 'Issue', measurable: 'Measurable', vision: 'Vision', pro_forma: 'Pro forma' };
const GROUPS: Array<{ kinds: ChangeKind[]; label: string }> = [
  { kinds: ['vision'], label: 'Vision' },
  { kinds: ['pro_forma'], label: 'Pro forma' },
  { kinds: ['goal'], label: 'Goals' },
  { kinds: ['rock'], label: 'Rocks' },
  { kinds: ['measurable'], label: 'Scorecard' },
  { kinds: ['issue'], label: 'Issues' },
  { kinds: ['task', 'todo'], label: 'Tasks and to-dos' },
];
const FILE_KIND: Record<FileKind, string> = { business_plan: 'Business plan', pro_forma: 'Pro forma', other: 'Other' };
const FIELD: Record<string, string> = {
  title: 'Title', doneDefinition: 'What done looks like', targetDate: 'Target date', quarterStart: 'Quarter starts', dueOn: 'Due',
  name: 'Name', target: 'Target', targetHigh: 'High target', horizon: 'Horizon', detail: 'Detail',
  'oneYear.revenue': '1-year revenue', 'oneYear.profit': '1-year profit', 'oneYear.byDate': '1-year date', 'oneYear.measurables': '1-year measurables',
  'threeYear.revenue': '3-year revenue', 'threeYear.profit': '3-year profit', 'threeYear.byDate': '3-year date', 'threeYear.measurables': '3-year measurables',
  'tenYearTarget.target': '10-year target', 'tenYearTarget.byDate': '10-year date', 'coreFocus.purpose': 'Purpose', 'coreFocus.niche': 'Niche',
  'marketing.targetMarket': 'Target market', 'marketing.provenProcess': 'Proven process', 'marketing.guarantee': 'Guarantee',
};
const label = (field: string): string => FIELD[field] ?? field;
const NUMBER_FIELDS = new Set(['target', 'targetHigh']);

export interface VentureProposalCardProps {
  proposal: VentureProposal | null; outcome: string | null; error: string | null; busy: boolean;
  onApply: () => void; onDiscard: () => void; onDismiss: () => void;
  /** Why Apply waits, e.g. "2 left to decide". */
  blocked?: string | null;
  /** Totals of an uploaded pro forma the proposed one does not reproduce. */
  calibrationOff?: number;
  note?: string | null;
  onRevise?: (revision: Revision) => void;
  onSaveFiles?: () => void;
}

/** One choice between the files: each file's value with its source, none picked, or a value the owner types. */
function Decide({ change, field, options, busy, onRevise }: {
  change: ChangeView; field: string; options: Array<{ value: string | number; source: string }>; busy: boolean; onRevise: (r: Revision) => void;
}) {
  const [typed, setTyped] = useState('');
  const name = `choice-${change.key}-${field}`;
  const number = NUMBER_FIELDS.has(field);
  return (
    <fieldset className="ven-choice">
      <legend><strong>{change.title}</strong>: {label(field)}</legend>
      {options.map((o, i) => (
        <label key={`${name}-${i}`} className="ven-choice-option">
          <input type="radio" name={name} checked={false} disabled={busy}
            onChange={() => onRevise({ settle: { [change.key]: { [field]: { option: i } } } })} />
          <span><strong>{String(o.value)}</strong> <span className="bud-hint">from {o.source}</span></span>
        </label>
      ))}
      <span className="ven-choice-other">
        <input type={number ? 'number' : 'text'} aria-label={`Other value for ${label(field)}`} placeholder="Other value" value={typed} disabled={busy}
          onChange={e => setTyped(e.target.value)} />
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || typed.trim() === ''}
          onClick={() => onRevise({ settle: { [change.key]: { [field]: { value: number ? Number(typed) : typed.trim() } } } })}>Use</button>
      </span>
    </fieldset>
  );
}

/** An item's editable fields, changed in place and checked by the server before they are kept. */
function Edit({ change, busy, onRevise, onDone }: { change: ChangeView; busy: boolean; onRevise: (r: Revision) => void; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(change.editable ?? {}).map(([k, v]) => [k, String(v)])));
  const fields = Object.keys(change.editable ?? {});
  return (
    <form className="ven-edit" onSubmit={e => {
      e.preventDefault();
      const edits: Record<string, string | number | null> = {};
      for (const f of fields) {
        const v = values[f] ?? '';
        if (v === String(change.editable?.[f] ?? '')) continue;
        edits[f] = v === '' ? null : NUMBER_FIELDS.has(f) ? Number(v) : v;
      }
      if (Object.keys(edits).length) onRevise({ edits: { [change.key]: edits } });
      onDone();
    }}>
      {fields.map(f => (
        <label key={f} className="ven-edit-field">
          <span>{label(f)}</span>
          <input type={NUMBER_FIELDS.has(f) ? 'number' : /Date|dueOn|quarterStart/.test(f) ? 'date' : 'text'} value={values[f] ?? ''} disabled={busy}
            onChange={e => setValues(v => ({ ...v, [f]: e.target.value }))} />
        </label>
      ))}
      <span className="bud-row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>Save</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDone}>Cancel</button>
      </span>
    </form>
  );
}

const units = (cents: number): string => {
  const n = Math.round(Math.abs(cents) / 100).toLocaleString('en-US');
  return cents < 0 ? `(${n})` : n;
};

/** The model built from the proposed assumptions against the uploaded pro forma's own totals, as the server checked it. */
function Calibration({ c }: { c: NonNullable<ChangeView['calibration']> }) {
  return (
    <div className="ven-calibration" role="group" aria-label="Checked against the uploaded pro forma">
      <span className={c.off === 0 ? 'bud-ok' : 'bud-error'}>
        {c.off === 0 ? `Checked: all ${c.matched} totals match the uploaded pro forma within ${c.tolerancePct}%.` : `Checked: ${c.off} of ${c.results.length} totals are more than ${c.tolerancePct}% off the uploaded pro forma.`}
      </span>
      <table className="bud-table">
        <thead><tr><th scope="col">Total</th><th scope="col">Year</th><th scope="col">File</th><th scope="col">Model</th><th scope="col">Off</th></tr></thead>
        <tbody>
          {c.results.map(r => (
            <tr key={`${r.metric}-${r.year}`} className={r.matches ? undefined : 'pf-off'} title={r.source}>
              <th scope="row">{r.metric}</th><td>{r.year}</td><td>{units(r.valueCents)}</td><td>{units(r.modelCents)}</td>
              <td>{r.matches ? '✓' : r.diffPct === null ? 'off' : `${r.diffPct > 0 ? '+' : ''}${r.diffPct}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Item({ change, busy, onRevise }: { change: ChangeView; busy: boolean; onRevise?: (r: Revision) => void }) {
  const [editing, setEditing] = useState(false);
  const ticked = !change.excluded;
  const canEdit = onRevise && Object.keys(change.editable ?? {}).length > 0 && !change.choices?.length;
  return (
    <li className={ticked ? undefined : 'is-unticked'}>
      <label className="ven-item">
        {onRevise && (
          <input type="checkbox" checked={ticked} disabled={busy} aria-label={`${ticked ? 'Untick' : 'Tick'} ${change.title}`}
            onChange={() => onRevise(ticked ? { exclude: [change.key] } : { include: [change.key] })} />
        )}
        <span>
          <strong>{KIND[change.kind]}</strong>: <span className="bud-comment-text">{change.title}</span> <span className="bud-hint">({change.detail})</span>
        </span>
      </label>
      {(change.source || change.derived || change.settled?.length) && (
        <span className="ven-item-notes">
          {change.source && <span className="bud-hint">From {change.source}.</span>}
          {change.derived && <span className="ven-derived">Derived: {change.derived}</span>}
          {change.settled?.map(s => <span key={s.field} className="bud-hint">{label(s.field)}: you chose {String(s.value)} ({s.source}).</span>)}
        </span>
      )}
      {change.calibration && <Calibration c={change.calibration} />}
      {canEdit && !editing && <button type="button" className="bud-link" disabled={busy} onClick={() => setEditing(true)}>Edit</button>}
      {canEdit && editing && <Edit change={change} busy={busy} onRevise={onRevise!} onDone={() => setEditing(false)} />}
    </li>
  );
}

export function VentureProposalCard({ proposal, outcome, error, busy, onApply, onDiscard, onDismiss, blocked = null, calibrationOff = 0, note = null, onRevise, onSaveFiles }: VentureProposalCardProps) {
  if (!proposal) {
    if (!outcome && !error) return null;
    return (
      <div className="chat-proposal" role="status">
        {outcome && <span>{outcome}</span>}
        {error && <span className="bud-error">{error}</span>}
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>Close</button>
      </div>
    );
  }
  const ticked = proposal.changes.filter(c => !c.excluded).length;
  const open = proposal.changes.flatMap(c => (c.excluded ? [] : (c.choices ?? []).map(choice => ({ change: c, ...choice }))));
  const files = proposal.sourceFiles ?? [];
  const waits = blocked ?? (ticked === 0 ? 'Nothing is ticked' : null);
  return (
    <section className="chat-proposal is-waiting" aria-labelledby="venture-proposal-h">
      <h2 id="venture-proposal-h" className="dash-card-title">
        Proposed for {proposal.business}: {ticked === proposal.changes.length ? proposal.changes.length : `${ticked} of ${proposal.changes.length}`}
      </h2>
      <p className="bud-hint">Nothing has been changed yet. Reply “yes” or press Apply, and every ticked change is made or none.</p>
      {proposal.summary && <p className="bud-hint">{proposal.summary}</p>}

      {files.length > 0 && (
        <div className="ven-files" aria-label="Made from">
          <span className="bud-hint">Made from:</span>
          {files.map(f => (
            <span key={f.fileId} className="ven-file">
              {f.filename}{' '}
              {onRevise
                ? (
                  <select aria-label={`What ${f.filename} is`} value={f.kind} disabled={busy} onChange={e => onRevise({ fileKinds: { [f.fileId]: e.target.value as FileKind } })}>
                    {(Object.keys(FILE_KIND) as FileKind[]).map(k => <option key={k} value={k}>{FILE_KIND[k]}</option>)}
                  </select>
                )
                : <span className="bud-hint">({FILE_KIND[f.kind]})</span>}
            </span>
          ))}
          {onSaveFiles && <button type="button" className="bud-link" disabled={busy} onClick={onSaveFiles}>Save the files only</button>}
        </div>
      )}

      {open.length > 0 && (
        <div className="ven-decide" role="group" aria-labelledby="venture-decide-h">
          <h3 id="venture-decide-h" className="ven-decide-title">Decide these</h3>
          <p className="bud-hint">The files disagree. Nothing is picked for you: choose a value, type your own, or untick the item.</p>
          {onRevise && open.map(o => <Decide key={`${o.change.key}-${o.field}`} change={o.change} field={o.field} options={o.options} busy={busy} onRevise={onRevise} />)}
        </div>
      )}

      {GROUPS.map(group => {
        const items = proposal.changes.filter(c => group.kinds.includes(c.kind));
        if (items.length === 0) return null;
        return (
          <details key={group.label} className="ven-group" open>
            <summary>{group.label} ({items.filter(c => !c.excluded).length})</summary>
            <ul className="bud-rule-changes">
              {items.map(c => <Item key={`${proposal.id} ${c.key}`} change={c} busy={busy} onRevise={onRevise} />)}
            </ul>
          </details>
        );
      })}

      {note && <p className="bud-hint" role="status">{note}</p>}
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || waits !== null} onClick={onApply}>
          {busy ? 'Working…' : calibrationOff > 0 ? `Apply with ${calibrationOff} total${calibrationOff === 1 ? '' : 's'} off` : 'Apply'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onDiscard}>Discard</button>
        {waits && <span className="bud-hint">{waits}</span>}
      </div>
    </section>
  );
}
