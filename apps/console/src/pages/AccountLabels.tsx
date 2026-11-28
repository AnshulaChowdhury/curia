// The owner's labels, and which account carries which. Labels are made, renamed and deleted here; budget categories are
// given theirs on the Budgets tab. Shown on the budget overview.

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { budgetClient, type BudgetLoad } from './budget-data.js';
import type { BudgetLabel, LabelledAccount } from './budget-utils.js';
import { LabelSelect } from './LabelSelect.js';

type Loaded = { labels: BudgetLabel[]; accounts: LabelledAccount[] };
export type LabelClient = Pick<typeof budgetClient, 'loadAccountLabels' | 'createLabel' | 'renameLabel' | 'deleteLabel' | 'setAccountLabel'>;

const SOURCE: Record<LabelledAccount['source'], string> = { bank: 'Connected bank', file: 'Imported file', manual: 'Entered by you' };
const MAX_NAME = 40;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function LabelRow({ label, busy, onRename, onDelete }: {
  label: BudgetLabel; busy: boolean; onRename: (name: string) => Promise<boolean>; onDelete: () => void;
}) {
  const [name, setName] = useState<string | null>(null); // null: not being renamed
  const [confirming, setConfirming] = useState(false);
  const used = `${plural(label.accounts, 'account')} and ${plural(label.categories, 'category', 'categories')}`;
  if (name !== null) {
    return (
      <li>
        <form className="bud-labelnew" onSubmit={e => { e.preventDefault(); void onRename(name).then(done => { if (done) setName(null); }); }}>
          <input className="bud-input" aria-label={`New name for ${label.name}`} value={name} maxLength={MAX_NAME} autoFocus onChange={e => setName(e.target.value)} />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>Save</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setName(null)}>Cancel</button>
        </form>
      </li>
    );
  }
  return (
    <li>
      <span>{label.name}</span>
      {confirming ? (
        <>
          <span role="status">Delete {label.name}? {used} will be left without a label.</span>
          <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={onDelete}>Delete</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)}>Keep</button>
        </>
      ) : (
        <>
          <span className="bud-hint">{used}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setName(label.name)} aria-label={`Rename ${label.name}`}>Rename</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(true)} aria-label={`Delete ${label.name}`}>Delete</button>
        </>
      )}
    </li>
  );
}

export function AccountLabels({ version = 0, client = budgetClient }: {
  /** Changes when accounts may have: the card then reads them again. */
  version?: number;
  client?: LabelClient;
}) {
  const [load, setLoad] = useState<BudgetLoad<Loaded> | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadAccountLabels();
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh, version]);

  /** Makes one change, then shows what the server now holds. Resolves false when the change did not save. */
  async function run(change: () => Promise<void>): Promise<boolean> {
    setBusy(true); setError(null);
    let done = true;
    try {
      await change();
    } catch (err) {
      console.error('budget label change failed', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      done = false;
    }
    await refresh();
    setBusy(false);
    return done;
  }

  function create(e: FormEvent) {
    e.preventDefault();
    const name = draft.trim();
    if (name) void run(() => client.createLabel(name)).then(done => { if (done) setDraft(''); });
  }

  const data = load?.state === 'ok' ? load.data : null;
  if (load?.state === 'locked') return null;
  return (
    <section className="dash-card" aria-labelledby="bud-labels-h">
      <h2 id="bud-labels-h" className="dash-card-title">Account labels</h2>
      <p className="bud-hint">Say whose each account is, with a name or “Joint”. Budget categories take the same labels on the Budgets tab.</p>
      {error && <p className="bud-error" role="alert">{error}</p>}
      {load?.state === 'error' && <p className="bud-error" role="alert">{load.message}</p>}
      {!load && <p className="bud-hint" role="status">Loading…</p>}
      {data && (
        <>
          {data.labels.length > 0 && (
            <ul className="bud-labels">{data.labels.map(l => (
              <LabelRow key={l.id} label={l} busy={busy}
                onRename={name => run(() => client.renameLabel(l.id, name))} onDelete={() => void run(() => client.deleteLabel(l.id))} />
            ))}</ul>
          )}
          <form className="bud-labelnew" onSubmit={create}>
            <input className="bud-input" aria-label="New label" placeholder="e.g. Joint" value={draft} maxLength={MAX_NAME} onChange={e => setDraft(e.target.value)} />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !draft.trim()}>Add label</button>
          </form>
          {data.accounts.length === 0 ? <p className="bud-hint">No accounts yet.</p> : (
            <div className="bud-table-wrap"><table className="bud-table">
              <thead><tr><th scope="col">Account</th><th scope="col">Label</th></tr></thead>
              <tbody>
                {data.accounts.map(a => (
                  <tr key={a.id ?? `name ${a.name}`}>
                    <td className="bud-name">{a.name}<div className="bud-hint">{SOURCE[a.source]}</div></td>
                    <td>
                      <LabelSelect className="bud-input bud-label-pick" labels={data.labels} value={a.labelId} name={`Label of ${a.name}`}
                        disabled={busy || data.labels.length === 0} onChange={labelId => void run(() => client.setAccountLabel(a, labelId))} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </>
      )}
    </section>
  );
}
