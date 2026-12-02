// One business's weekly scorecard: a handful of numbers watched every week, each with a target and an owner, over the last
// thirteen weeks. The owner types in each week's number; a roll-up adds up the same number of the businesses below. A week
// with no number is missing, never zero. Everything is plain text and numbers. The server decides what is kept; this page
// says what happened.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { PersonSelect, type Save } from './PlanParts.js';
import {
  DIRECTION_LABEL, UNIT_LABEL, scorecardClient,
  type Candidate, type Cell, type Direction, type Measurable, type MeasurableInput, type ScorecardRow, type Unit, type Scorecard as ScorecardData,
} from './scorecard-data.js';
import { PERSON_LABEL, type Person } from './traction-data.js';
import type { VentureLoad, VentureNode } from './venture-data.js';
import { cellState, cellText, formatValue, goalLabel, pulledNote, shiftWeek, weekLabel } from './scorecard-utils.js';
import { metricsClient, type Measure, type Source, type SourceOptions } from './metrics-data.js';
import { pathNames } from './venture-utils.js';

export type ScorecardPageClient = Pick<typeof scorecardClient,
  'loadScorecard' | 'createMeasurable' | 'updateMeasurable' | 'archiveMeasurable' | 'restoreMeasurable' | 'setValue' | 'setMembers' | 'raiseIssue'>;

/** What a measurable can be pulled from, read when the form opens. */
export interface PullOptions { source: Source; measures: Measure[]; options: SourceOptions | null }
export type ScorecardMetrics = Pick<typeof metricsClient, 'loadSources' | 'loadOptions'>;
interface Loaded { card: ScorecardData; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const SUMMABLE_BY_DEFAULT: Record<Unit, boolean> = { currency: true, count: true, hours: true, percent: false, number: false };
const amount = (text: string): number | null => (text.trim() === '' ? null : Number(text));

/** What a roll-up adds up: the matching measurables of the businesses below, chosen with ticks. */
function MemberPicker({ candidates, chosen, onChange }: { candidates: Candidate[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  if (candidates.length === 0) return <p className="bud-hint">No business below this one has a number of that kind to add up yet.</p>;
  return (
    <fieldset className="ven-list">
      <legend>Adds up</legend>
      {candidates.map(c => (
        <label key={c.id} className="ven-check">
          <input
            type="checkbox" checked={chosen.includes(c.id)}
            onChange={e => onChange(e.target.checked ? [...chosen, c.id] : chosen.filter(id => id !== c.id))}
          /> {c.nodeName}: {c.name}
        </label>
      ))}
    </fieldset>
  );
}

function MeasurableForm({ initial, candidates, pull, busy, submit, onSubmit, onCancel }: {
  initial?: Measurable; candidates: Candidate[]; pull?: PullOptions | null; busy: boolean; submit: string; onSubmit: Save<MeasurableInput>; onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [unit, setUnit] = useState<Unit>(initial?.unit ?? 'count');
  const [currency, setCurrency] = useState(initial?.currency ?? 'CAD');
  const [direction, setDirection] = useState<Direction>(initial?.direction ?? 'at_least');
  const [target, setTarget] = useState(initial?.target === null || initial?.target === undefined ? '' : String(initial.target));
  const [targetHigh, setTargetHigh] = useState(initial?.targetHigh === null || initial?.targetHigh === undefined ? '' : String(initial.targetHigh));
  const [owner, setOwner] = useState<Person>(initial?.owner ?? 'owner');
  const [summable, setSummable] = useState(initial?.summable ?? SUMMABLE_BY_DEFAULT.count);
  const [rollup, setRollup] = useState(false);
  const [members, setMembers] = useState<string[]>([]);
  const [pulling, setPulling] = useState(false);
  const [measureKey, setMeasureKey] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const measure = pulling && pull ? pull.measures.find(m => m.key === measureKey) ?? null : null;
  const matching = candidates.filter(c => c.unit === unit && (unit !== 'currency' || c.currency === currency.toUpperCase()));

  async function go(e: FormEvent) {
    e.preventDefault();
    const body: MeasurableInput = { name, owner, direction, target: amount(target), targetHigh: direction === 'between' ? amount(targetHigh) : null };
    if (!initial && measure && pull) {
      body.unit = measure.unit;
      if (measure.unit === 'currency') body.currency = pull.options?.currency ?? currency;
      body.source = { sourceId: pull.source.id, measureKey: measure.key, params: Object.fromEntries(Object.entries(choices).filter(([k, v]) => v !== '' && measure.params.includes(k))) };
    } else if (!initial) {
      body.unit = unit;
      if (unit === 'currency') body.currency = currency;
      if (rollup) body.memberIds = members; else body.summable = summable;
    }
    setError(await onSubmit(body));
  }

  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-n`}><span>Measurable</span>
        <input id={`${id}-n`} className="bud-input" type="text" required maxLength={120} value={name} onChange={e => setName(e.target.value)} />
      </label>
      {!initial && pull && (
        <label className="ven-check ven-wide"><input type="checkbox" checked={pulling} onChange={e => { setPulling(e.target.checked); setRollup(false); setMeasureKey(e.target.checked ? pull.measures[0]?.key ?? '' : ''); setChoices({}); }} /> Pull the number from {pull.source.name}</label>
      )}
      {measure && pull && (
        <>
          <label className="bud-field" htmlFor={`${id}-m`}><span>Pull</span>
            <select id={`${id}-m`} className="bud-input" value={measureKey} onChange={e => { setMeasureKey(e.target.value); setChoices({}); }}>
              {pull.measures.map(m => <option key={m.key} value={m.key}>{m.label}{m.captureOnly ? ' (as of now)' : ''}</option>)}
            </select>
          </label>
          {measure.params.map(param => (
            <label key={param} className="bud-field" htmlFor={`${id}-p-${param}`}><span>{param === 'location' ? 'Location' : 'Class'}</span>
              <select id={`${id}-p-${param}`} className="bud-input" value={choices[param] ?? ''} onChange={e => setChoices({ ...choices, [param]: e.target.value })}>
                <option value="">All of the company</option>
                {(pull.options?.choices[param] ?? []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          ))}
          {measure.captureOnly && <p className="bud-hint ven-wide">A balance is kept only from the day it is read; past weeks cannot be filled in.</p>}
        </>
      )}
      {!measure && <label className="bud-field" htmlFor={`${id}-u`}><span>Kind of number</span>
        <select id={`${id}-u`} className="bud-input" value={unit} disabled={!!initial} onChange={e => { const u = e.target.value as Unit; setUnit(u); setSummable(SUMMABLE_BY_DEFAULT[u]); setMembers([]); }}>
          {(Object.keys(UNIT_LABEL) as Unit[]).map(u => <option key={u} value={u}>{UNIT_LABEL[u]}</option>)}
        </select>
      </label>}
      {!measure && unit === 'currency' && (
        <label className="bud-field" htmlFor={`${id}-c`}><span>Currency</span>
          <input id={`${id}-c`} className="bud-input" type="text" maxLength={3} value={currency} disabled={!!initial} onChange={e => setCurrency(e.target.value.toUpperCase())} />
        </label>
      )}
      <label className="bud-field" htmlFor={`${id}-d`}><span>Good is</span>
        <select id={`${id}-d`} className="bud-input" value={direction} onChange={e => setDirection(e.target.value as Direction)}>
          {(Object.keys(DIRECTION_LABEL) as Direction[]).map(d => <option key={d} value={d}>{DIRECTION_LABEL[d]}</option>)}
        </select>
      </label>
      <label className="bud-field" htmlFor={`${id}-t`}><span>{direction === 'between' ? 'From' : 'Target'}</span>
        <input id={`${id}-t`} className="bud-input" type="number" step="any" value={target} onChange={e => setTarget(e.target.value)} />
      </label>
      {direction === 'between' && (
        <label className="bud-field" htmlFor={`${id}-h`}><span>To</span>
          <input id={`${id}-h`} className="bud-input" type="number" step="any" value={targetHigh} onChange={e => setTargetHigh(e.target.value)} />
        </label>
      )}
      <PersonSelect label="Who" value={owner} onChange={setOwner} />
      {!initial && !measure && (
        <>
          <label className="ven-check ven-wide"><input type="checkbox" checked={rollup} onChange={e => { setRollup(e.target.checked); setMembers([]); }} /> Add up the same number of the businesses below</label>
          {rollup ? <div className="ven-wide"><MemberPicker candidates={matching} chosen={members} onChange={setMembers} /></div> : (
            <label className="ven-check ven-wide"><input type="checkbox" checked={summable} onChange={e => setSummable(e.target.checked)} /> Can be added to the same number of other businesses</label>
          )}
        </>
      )}
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || name.trim() === '' || (rollup && members.length === 0)}>{submit}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

export function Scorecard({ nodeId, client = scorecardClient, metrics }: { nodeId: string; client?: ScorecardPageClient; metrics?: ScorecardMetrics }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [ending, setEnding] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ id: string; week: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [members, setMembers] = useState<string[] | null>(null);
  const [pull, setPull] = useState<PullOptions | null>(null);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadScorecard(nodeId, ending);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId, ending]);
  useEffect(() => { void refresh(); }, [refresh]);
  // When the form for a new measurable opens, find out what it could be pulled from (the first source that is switched on).
  useEffect(() => {
    if (!adding || !metrics) return;
    let live = true;
    void (async () => {
      const sources = await metrics.loadSources();
      const source = sources.state === 'ok' ? sources.data.sources.find(s => s.enabled) : undefined;
      if (!live || sources.state !== 'ok' || !source) { if (live) setPull(null); return; }
      const options = await metrics.loadOptions(source.id);
      if (live) setPull({ source, measures: sources.data.measures[source.kind] ?? [], options: options.state === 'ok' ? options.data : null });
    })();
    return () => { live = false; };
  }, [adding, metrics]);

  const data = load?.state === 'ok' ? load.data : null;
  const card = data?.card ?? null;
  const archived = data?.nodes.find(n => n.id === nodeId)?.archivedAt != null;
  const disabled = busy || archived;
  const live = card?.rows.filter(r => r.archivedAt === null) ?? [];
  const away = card?.rows.filter(r => r.archivedAt !== null) ?? [];
  const row = picked && card ? card.rows.find(r => r.id === picked.id) ?? null : null;
  // The server answers for every week shown; a week it left out reads as missing rather than hiding the panel.
  const cell: Cell | undefined = row && picked ? row.cells[picked.week] ?? { value: null, entered: false, onTrack: null } : undefined;

  /** Run a change, then read everything again. Returns the server's words on a refusal, for the form that asked. */
  async function change(work: () => Promise<unknown>, done?: string): Promise<string | null> {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      return said(err);
    }
    setBusy(false);
    if (done) setNote({ kind: 'ok', text: done });
    await refresh();
    return null;
  }
  const inline = async (work: () => Promise<unknown>, done?: string) => {
    const failed = await change(work, done);
    if (failed) setNote({ kind: 'error', text: failed });
  };

  function pick(r: ScorecardRow, week: string) {
    setPicked({ id: r.id, week });
    const v = r.cells[week]?.value;
    setTyped(v === null || v === undefined ? '' : String(v));
    setMembers(null);
  }

  const last = card ? card.weeks[card.weeks.length - 1]! : '';
  const title = data ? pathNames(data.nodes, nodeId).join(' / ') : 'Scorecard';

  return (
    <ProjectsShell active="scorecard" nodeId={nodeId}>
      <ProjectsGate load={load?.state === 'ok' && !card ? { state: 'error', message: 'No such business.' } : load} />
      {card && data && (
        <>
          <section className="dash-card" aria-labelledby="ven-card-h">
            <div className="ven-head">
              <div>
                <h2 id="ven-card-h" className="dash-card-title">{title}: scorecard</h2>
                <p className="bud-hint">Weeks start on Monday. A week with no number is missing, never zero. Pick a week to type its number in.</p>
              </div>
              <div className="ven-actions" role="group" aria-label="Weeks shown">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEnding(shiftWeek(last, -4))}>Earlier</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={last >= card.currentWeek} onClick={() => setEnding(last >= shiftWeek(card.currentWeek, -4) ? undefined : shiftWeek(last, 4))}>Later</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={last >= card.currentWeek} onClick={() => setEnding(undefined)}>Latest</button>
                {!adding && <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => { setAdding(true); setEditing(null); }}>Add a measurable</button>}
              </div>
            </div>
            {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to change its scorecard.</p>}
            {adding && (
              <MeasurableForm
                candidates={card.candidates} pull={pull} busy={disabled} submit="Add measurable" onCancel={() => setAdding(false)}
                onSubmit={async body => {
                  const failed = await change(() => client.createMeasurable(nodeId, body), `Added ${body.name?.trim() ?? 'the measurable'}.`);
                  if (!failed) setAdding(false);
                  return failed;
                }}
              />
            )}
            {note && <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>{note.text}</p>}

            {live.length === 0 ? <p className="dash-card-quiet">No measurables yet. Add the handful of numbers you want to see every week.</p> : (
              <div className="ven-grid-wrap">
                <table className="ven-grid">
                  <thead>
                    <tr>
                      <th scope="col">Measurable</th>
                      <th scope="col">Goal</th>
                      {card.weeks.map(w => <th key={w} scope="col" className={w === card.currentWeek ? 'is-now' : ''} title={`Week starting ${w}`}>{weekLabel(w)}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {live.map(r => (
                      <tr key={r.id}>
                        <th scope="row" className="ven-grid-name">
                          <span className="ven-rock-title">{r.name}</span>
                          <span className="ven-kind">{PERSON_LABEL[r.owner]}{r.sourceKind === 'rollup' ? ', adds up businesses below' : r.sourceKind === 'connector' ? ', pulled from a source' : ''}</span>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-label={`Edit ${r.name}`} onClick={() => { setEditing(editing === r.id ? null : r.id); setAdding(false); }}>Edit</button>
                        </th>
                        <td className="bud-hint">{goalLabel(r)}</td>
                        {card.weeks.map(w => {
                          const c = r.cells[w];
                          const text = cellText(r, c);
                          return (
                            <td key={w} className={`ven-cell is-${cellState(c)}${picked?.id === r.id && picked.week === w ? ' is-picked' : ''}`}>
                              <button type="button" className="ven-cell-btn" aria-label={`${r.name}, week of ${w}${text ? `: ${text}` : ', no number'}${c?.pulled?.state === 'partial' && !c.entered ? ', so far' : ''}`} onClick={() => pick(r, w)}>{text || '–'}</button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {editing && live.find(r => r.id === editing) && (
            <section className="dash-card" aria-label="Change a measurable">
              <MeasurableForm
                initial={live.find(r => r.id === editing)!} candidates={card.candidates} busy={disabled} submit="Save" onCancel={() => setEditing(null)}
                onSubmit={async body => {
                  const failed = await change(() => client.updateMeasurable(editing, body), `Saved ${body.name?.trim() ?? 'the measurable'}.`);
                  if (!failed) setEditing(null);
                  return failed;
                }}
              />
              <div className="ven-actions">
                <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => void inline(async () => { await client.archiveMeasurable(editing); setEditing(null); }, 'Put away.')}>Put away</button>
              </div>
            </section>
          )}

          {row && picked && cell && (
            <section className="dash-card" aria-labelledby="ven-week-h">
              <h2 id="ven-week-h" className="dash-card-title">{row.name}, week of {weekLabel(picked.week)}</h2>
              <p className="bud-hint">
                {goalLabel(row) ? `Goal: ${goalLabel(row)}. ` : 'No goal set. '}
                {cell.value !== null ? `This week: ${formatValue(row, cell.value)}${cell.onTrack === true ? ', on track' : cell.onTrack === false ? ', off track' : ''}.` : 'No number for this week yet.'}
              </p>
              {cell.pulled !== undefined && (
                <p className="bud-hint">
                  {cell.entered && cell.pulled && cell.pulled.value !== null ? `The source says ${formatValue(row, cell.pulled.value)}; the number you typed is used. ` : ''}
                  {pulledNote(cell)}
                </p>
              )}
              {row.sourceKind !== 'rollup' ? (
                <form className="ven-form" onSubmit={e => { e.preventDefault(); void inline(() => client.setValue(row.id, picked.week, Number(typed)), `Saved ${row.name}, week of ${weekLabel(picked.week)}.`); }}>
                  <label className="bud-field" htmlFor="ven-typed"><span>{row.sourceKind === 'connector' ? 'Your own number (replaces the source\'s)' : 'Number'}</span>
                    <input id="ven-typed" className="bud-input" type="number" step="any" value={typed} onChange={e => setTyped(e.target.value)} />
                  </label>
                  <div className="ven-form-actions">
                    <button type="submit" className="btn btn-primary btn-sm" disabled={disabled || typed.trim() === '' || Number.isNaN(Number(typed))}>Save number</button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || !cell.entered} onClick={() => void inline(() => client.setValue(row.id, picked.week, null), 'Cleared.')}>{row.sourceKind === 'connector' ? 'Use the source\'s number' : 'Clear the week'}</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPicked(null)}>Close</button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="bud-hint">{cell.reported ? `${cell.reported.have} of ${cell.reported.total} reported. ` : ''}It adds up: {row.members.map(m => `${m.nodeName}: ${m.name}`).join('; ')}.</p>
                  {members === null
                    ? <div className="ven-actions"><button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => setMembers(row.members.map(m => m.id))}>Change what it adds up</button><button type="button" className="btn btn-secondary btn-sm" onClick={() => setPicked(null)}>Close</button></div>
                    : (
                      <>
                        <MemberPicker candidates={card.candidates.filter(c => c.unit === row.unit && (row.unit !== 'currency' || c.currency === row.currency))} chosen={members} onChange={setMembers} />
                        <div className="ven-actions">
                          <button type="button" className="btn btn-primary btn-sm" disabled={disabled || members.length === 0} onClick={() => void inline(async () => { await client.setMembers(row.id, members); setMembers(null); }, `Saved what ${row.name} adds up.`)}>Save</button>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMembers(null)}>Cancel</button>
                        </div>
                      </>
                    )}
                </>
              )}
              {cell.onTrack === false && (
                <div className="ven-actions">
                  <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => void inline(() => client.raiseIssue(row.id, picked.week), `Raised an issue about ${row.name}. It is on the Issues tab.`)}>Raise an issue about this week</button>
                </div>
              )}
            </section>
          )}

          {away.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-away-h">
              <h2 id="ven-away-h" className="dash-card-title">Put away</h2>
              <ul className="ven-history">
                {away.map(r => (
                  <li key={r.id}>
                    <span>{r.name}</span>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-label={`Restore ${r.name}`} onClick={() => void inline(() => client.restoreMeasurable(r.id), `Restored ${r.name}.`)}>Restore</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </ProjectsShell>
  );
}

export default function ScorecardRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/scorecard' });
  return <Scorecard nodeId={nodeId} metrics={metricsClient} />;
}
