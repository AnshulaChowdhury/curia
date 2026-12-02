// The data sources behind the scorecards (ADR-092): where numbers are pulled from, whether the last reading worked, and the
// buttons to read now or fill in past weeks. One source of each kind serves every business; which part of it a measurable
// reads (a location, a class) is chosen on that measurable. A reading only reads: nothing here changes QuickBooks.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { SOURCE_LABEL, metricsClient, type Run, type Source, type SourceKind, type SourceOptions, type Sources } from './metrics-data.js';
import type { VentureLoad } from './venture-data.js';
import { dayLabel } from './venture-utils.js';

export type DataPageClient = Pick<typeof metricsClient, 'loadSources' | 'createSource' | 'updateSource' | 'loadOptions' | 'loadRuns' | 'runSource'>;
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const BACKFILL = [13, 26, 52, 104] as const;

const RUN_WORDS: Record<Run['status'], string> = { running: 'Reading now', ok: 'Done', failed: 'Failed', expired: 'Stopped moving' };
const TRIGGER_WORDS: Record<Run['trigger'], string> = { schedule: 'Scheduled', manual: 'Read now', backfill: 'Past weeks' };

function SourceCard({ source, client, busy, onChange, report }: {
  source: Source; client: DataPageClient; busy: boolean; onChange: () => Promise<void>; report: (note: { kind: 'ok' | 'error'; text: string }) => void;
}) {
  const [options, setOptions] = useState<VentureLoad<SourceOptions> | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [weeks, setWeeks] = useState<number>(26);
  const [working, setWorking] = useState(false);
  const asked = useRef(0);

  const refreshRuns = useCallback(async () => {
    const mine = ++asked.current;
    const r = await client.loadRuns(source.id);
    if (asked.current === mine && r.state === 'ok') setRuns(r.data);
  }, [client, source.id]);
  useEffect(() => {
    void refreshRuns();
    void client.loadOptions(source.id).then(setOptions);
  }, [client, source.id, refreshRuns]);
  // While a reading is going on, look again every few seconds.
  const going = runs.some(r => r.status === 'running');
  useEffect(() => {
    if (!going) return undefined;
    const t = setInterval(() => { void refreshRuns(); void onChange(); }, 4000);
    return () => clearInterval(t);
  }, [going, refreshRuns, onChange]);

  async function act(work: () => Promise<unknown>, done: string) {
    setWorking(true);
    try {
      await work();
      report({ kind: 'ok', text: done });
    } catch (err) {
      report({ kind: 'error', text: said(err) });
    }
    setWorking(false);
    await Promise.all([refreshRuns(), onChange()]);
  }
  const disabled = busy || working;
  const opt = options?.state === 'ok' ? options.data : null;

  return (
    <section className="dash-card" aria-labelledby={`src-${source.id}`}>
      <div className="ven-head">
        <div>
          <h2 id={`src-${source.id}`} className="dash-card-title">{source.name}</h2>
          <p className="bud-hint">
            {source.measurables} {source.measurables === 1 ? 'measurable reads' : 'measurables read'} from it.
            {source.lastSuccessAt ? ` Last read ${dayLabel(source.lastSuccessAt)}.` : ' Not read yet.'}
            {source.enabled ? '' : ' Switched off: it is not read on its own.'}
          </p>
        </div>
        <div className="ven-actions">
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => void act(() => client.updateSource(source.id, { enabled: !source.enabled }), source.enabled ? 'Switched off.' : 'Switched on.')}>
            {source.enabled ? 'Switch off' : 'Switch on'}
          </button>
        </div>
      </div>
      {source.lastError && <p className="bud-error" role="alert">The last reading failed: {source.lastError}{source.consecutiveFailures > 1 ? ` (${source.consecutiveFailures} times running)` : ''}</p>}
      {options?.state === 'ok' && (opt && opt.connected
        ? <p className="bud-hint">Connected{opt.currency ? `, in ${opt.currency}` : ''}. {opt.choices['location']?.length ?? 0} locations and {opt.choices['class']?.length ?? 0} classes can be chosen on a measurable.</p>
        : <p className="bud-error" role="alert">{opt?.message ?? 'Not connected.'}</p>)}
      {options && options.state !== 'ok' && <p className="bud-hint">Could not check the connection.</p>}
      <div className="ven-actions" role="group" aria-label={`Read ${source.name}`}>
        <button type="button" className="btn btn-primary btn-sm" disabled={disabled || going} onClick={() => void act(() => client.runSource(source.id), 'Reading the last few weeks.')}>Read now</button>
        <label className="bud-field ven-inline" htmlFor={`bf-${source.id}`}><span>Fill in past weeks</span>
          <select id={`bf-${source.id}`} className="bud-input ven-status" value={weeks} onChange={e => setWeeks(Number(e.target.value))}>
            {BACKFILL.map(n => <option key={n} value={n}>{n} weeks</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || going} onClick={() => void act(() => client.runSource(source.id, weeks), `Reading ${weeks} weeks back.`)}>Fill in</button>
      </div>
      <p className="bud-hint">A number you type for a week always wins over what the source says, and clearing it brings the source's back. A week still open is shown as it stands and is not added into roll-ups until it is over.</p>
      {runs.length > 0 && (
        <>
          <h3 className="ven-sub">Recent readings</h3>
          <ul className="ven-history">
            {runs.map(r => (
              <li key={r.id}>
                <span>{dayLabel(r.startedAt)}, {TRIGGER_WORDS[r.trigger].toLowerCase()}</span>
                <span className="bud-hint">{RUN_WORDS[r.status]}{r.status === 'ok' ? `: ${r.pointsWritten} numbers for ${r.measurables} measurables` : r.error ? `: ${r.error}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function Data({ client = metricsClient }: { client?: DataPageClient }) {
  const [load, setLoad] = useState<VentureLoad<Sources> | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadSources();
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const missing = (data?.available ?? []).filter(k => !data?.sources.some(s => s.kind === k));

  async function setUp(kind: SourceKind) {
    setBusy(true);
    setNote(null);
    try {
      await client.createSource(kind);
      setNote({ kind: 'ok', text: `${SOURCE_LABEL[kind]} is set up.` });
    } catch (err) {
      setNote({ kind: 'error', text: said(err) });
    }
    setBusy(false);
    await refresh();
  }

  return (
    <ProjectsShell active="data">
      <ProjectsGate load={load} />
      {data && (
        <>
          <section className="dash-card" aria-labelledby="ven-data-h">
            <h2 id="ven-data-h" className="dash-card-title">Data sources</h2>
            <p className="bud-hint">Numbers can be pulled into a scorecard instead of typed. A source reads once a day and again when asked, and only ever reads. Choose what a measurable pulls when you add it on the Scorecard tab.</p>
            {note && <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>{note.text}</p>}
            {missing.length > 0 && (
              <div className="ven-actions" role="group" aria-label="Set up a source">
                {missing.map(k => <button key={k} type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void setUp(k)}>Set up {SOURCE_LABEL[k]}</button>)}
              </div>
            )}
            {data.available.length === 0 && <p className="dash-card-quiet">No data source is available on this installation.</p>}
            {data.sources.length === 0 && data.available.length > 0 && <p className="dash-card-quiet">No source is set up yet. QuickBooks must be connected first, on the API connections page.</p>}
          </section>
          {data.sources.map(s => <SourceCard key={s.id} source={s} client={client} busy={busy} onChange={refresh} report={setNote} />)}
        </>
      )}
    </ProjectsShell>
  );
}

export default function DataRoute() {
  return <Data />;
}
