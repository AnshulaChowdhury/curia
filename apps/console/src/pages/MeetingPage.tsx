// One business's weekly meeting: a fixed order (check-in, scorecard, rocks, headlines, to-dos, issues, wrap-up), with the
// plan's live numbers beside each part, a few changes that can be made on the spot, and short notes kept as you go. Closing it
// takes a rating and records where the plan stood. A closed meeting is a record and never changes. Everything is plain text.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { TaskList, type Save } from './PlanParts.js';
import { SEGMENTS, meetingClient, type Meeting, type MeetingList, type MeetingSnapshot, type Segment } from './meeting-data.js';
import { scorecardClient, type Scorecard } from './scorecard-data.js';
import { issuesClient, type Issue } from './issues-data.js';
import { PERSON_LABEL, ROCK_STATUS_LABEL, tractionClient, type PlanTask, type RockStatus, type Traction, type TaskInput } from './traction-data.js';
import { ventureClient, type VentureLoad, type VentureNode } from './venture-data.js';
import { cellState, cellText, goalLabel, weekLabel, formatValue } from './scorecard-utils.js';
import { lastWeeksTodos, snapshotSummary } from './meeting-utils.js';
import { dayLabel, pathNames } from './venture-utils.js';
import { progressOf, shortDay, tasksOf } from './traction-utils.js';

export type MeetingPageClient = Pick<typeof meetingClient, 'loadMeetings' | 'startMeeting' | 'saveNotes' | 'closeMeeting' | 'discardMeeting'>
  & Pick<typeof ventureClient, 'loadNodes'> & Pick<typeof scorecardClient, 'loadScorecard'>
  & Pick<typeof tractionClient, 'loadTraction' | 'loadTodos' | 'updateRock' | 'updateTask' | 'createTodo'>
  & Pick<typeof issuesClient, 'loadIssues' | 'updateIssue' | 'createIssue'>;

const defaultClient: MeetingPageClient = { ...meetingClient, loadNodes: ventureClient.loadNodes, loadScorecard: scorecardClient.loadScorecard, ...tractionClient, ...issuesClient };

interface Live { card: Scorecard; plan: Traction; todos: PlanTask[]; issues: Issue[] }
interface Loaded { meetings: MeetingList; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

/** A closed meeting laid out: what it saw, and what was said. */
function Past({ meeting }: { meeting: Meeting }) {
  const s: MeetingSnapshot | null = meeting.snapshot;
  return (
    <div className="ven-past">
      <p className="bud-hint">Held {shortDay(meeting.heldOn)}, rated {meeting.rating} out of 10. Week of {s ? weekLabel(s.week) : ''}.</p>
      {s && (
        <>
          <h3 className="ven-sub">Scorecard</h3>
          <ul className="ven-history">
            {s.scorecard.map(r => (
              <li key={r.name}>
                <span>{r.name}</span>
                <span className="bud-hint">{r.value === null ? 'No number' : formatValue({ unit: r.unit as never, currency: r.currency }, r.value)}{r.onTrack === false ? ', off track' : r.onTrack === true ? ', on track' : ''}</span>
              </li>
            ))}
          </ul>
          <h3 className="ven-sub">Rocks</h3>
          <ul className="ven-history">
            {s.rocks.items.map(r => <li key={r.title}><span>{r.title}</span><span className="bud-hint">{ROCK_STATUS_LABEL[r.status as RockStatus] ?? r.status}, {r.tasksDone} of {r.tasksTotal} tasks done</span></li>)}
          </ul>
          <h3 className="ven-sub">To-dos and issues</h3>
          <p className="bud-hint">
            {s.todos.rate === null ? 'No to-dos were due.' : `${s.todos.done} of ${s.todos.total} to-dos done (${s.todos.rate}%).`}{' '}
            {s.issues.solved.length > 0 ? `Solved: ${s.issues.solved.join('; ')}. ` : 'Nothing solved. '}
            {s.issues.raised} raised, {s.issues.openShortTerm} short-term and {s.issues.openLongTerm} long-term still open.
          </p>
        </>
      )}
      {Object.keys(meeting.notes).length > 0 && (
        <>
          <h3 className="ven-sub">Notes</h3>
          <dl className="ven-notes">
            {SEGMENTS.filter(seg => meeting.notes[seg.key]).map(seg => (<div key={seg.key}><dt>{seg.label}</dt><dd>{meeting.notes[seg.key]}</dd></div>))}
          </dl>
        </>
      )}
    </div>
  );
}

export function Meetings({ nodeId, client = defaultClient }: { nodeId: string; client?: MeetingPageClient }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [segment, setSegment] = useState<Segment>('checkin');
  const [notes, setNotes] = useState<Partial<Record<Segment, string>>>({});
  const [rating, setRating] = useState(8);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [raise, setRaise] = useState('');
  const asked = useRef(0);
  const notesFor = useRef<string | null>(null);

  const loadLive = useCallback(async () => {
    const [card, plan, todos, issues] = await Promise.all([client.loadScorecard(nodeId), client.loadTraction(nodeId), client.loadTodos(nodeId), client.loadIssues(nodeId)]);
    if (card.state !== 'ok' || plan.state !== 'ok' || todos.state !== 'ok' || issues.state !== 'ok') {
      setLive(null);
      setLiveError('Could not load the scorecard, rocks, to-dos and issues for the meeting.');
      return;
    }
    setLiveError(null);
    setLive({ card: card.data.card, plan: plan.data.traction, todos: todos.data.todos, issues: issues.data.issues });
  }, [client, nodeId]);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const [meetings, nodes] = await Promise.all([client.loadMeetings(nodeId), client.loadNodes()]);
    if (asked.current !== mine) return;
    if (meetings.state !== 'ok') { setLoad(meetings); return; }
    if (nodes.state !== 'ok') { setLoad(nodes); return; }
    setLoad({ state: 'ok', data: { meetings: meetings.data, nodes: nodes.data } });
    const open = meetings.data.open;
    // The notes on screen are the draft; they start from what is saved, once per meeting.
    if (open && notesFor.current !== open.id) { notesFor.current = open.id; setNotes({ ...open.notes }); setSegment('checkin'); }
    if (open) await loadLive(); else setLive(null);
  }, [client, nodeId, loadLive]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const archived = node?.archivedAt != null;
  const open = data?.meetings.open ?? null;
  const disabled = busy || archived;
  const saved = open?.notes ?? {};
  const changed = (seg: Segment) => (notes[seg] ?? '') !== (saved[seg] ?? '');

  /** Run a change; the server's words go in the note. Returns whether it worked. */
  async function run(work: () => Promise<unknown>, done?: string, reload = true): Promise<boolean> {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      setNote({ kind: 'error', text: said(err) });
      return false;
    }
    setBusy(false);
    if (done) setNote({ kind: 'ok', text: done });
    if (reload) await refresh(); else await loadLive();
    return true;
  }

  /** What changes on the spot in the plan is read again, not the meeting itself. */
  const inPlan = (work: () => Promise<unknown>, done?: string) => run(work, done, false);
  const planTask = async (work: () => Promise<unknown>): Promise<string | null> => {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      return said(err);
    }
    setBusy(false);
    await loadLive();
    return null;
  };
  const updateTask: Save<{ taskId: string; patch: TaskInput }> = ({ taskId, patch }) => planTask(() => client.updateTask(taskId, patch));

  async function saveCurrent(): Promise<boolean> {
    if (!open || !changed(segment)) return true;
    return run(() => client.saveNotes(open.id, { [segment]: notes[segment] ?? '' }), 'Notes saved.');
  }
  async function go(next: Segment) {
    if (await saveCurrent()) setSegment(next);
  }

  const index = SEGMENTS.findIndex(s => s.key === segment);
  const heading = data ? pathNames(data.nodes, nodeId).join(' / ') : 'Meeting';
  const closed = viewing ? data?.meetings.recent.find(m => m.id === viewing) ?? null : null;

  function panel(seg: Segment) {
    if (!live) return null;
    const last = live.card.weeks[live.card.weeks.length - 1]!;
    const before = live.card.weeks[live.card.weeks.length - 2];
    if (seg === 'scorecard') {
      const rows = live.card.rows.filter(r => r.archivedAt === null);
      return rows.length === 0 ? <p className="dash-card-quiet">No measurables yet. Add them on the Scorecard tab.</p> : (
        <div className="ven-grid-wrap">
          <table className="ven-grid">
            <thead><tr><th scope="col">Measurable</th><th scope="col">Goal</th>{before && <th scope="col">{weekLabel(before)}</th>}<th scope="col">{weekLabel(last)}</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <th scope="row" className="ven-grid-name"><span className="ven-rock-title">{r.name}</span><span className="ven-kind">{PERSON_LABEL[r.owner]}</span></th>
                  <td className="bud-hint">{goalLabel(r)}</td>
                  {before && <td className={`ven-cell is-${cellState(r.cells[before])}`}><span className="ven-cell-btn">{cellText(r, r.cells[before]) || '–'}</span></td>}
                  <td className={`ven-cell is-${cellState(r.cells[last])}`}><span className="ven-cell-btn">{cellText(r, r.cells[last]) || '–'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (seg === 'rocks') {
      return live.plan.rocks.length === 0 ? <p className="dash-card-quiet">No rocks this quarter. Add them on the Rocks tab.</p> : (
        <ul className="ven-tree">
          {live.plan.rocks.map((r) => {
            const { done, total } = progressOf(tasksOf(live.plan.tasks, { rockId: r.id }));
            return (
              <li key={r.id} className="ven-node">
                <div className="ven-task-row">
                  <strong className="ven-rock-title">{r.title}</strong>
                  <span className="ven-kind">{PERSON_LABEL[r.owner]}</span>
                  <span className="bud-hint">Due {shortDay(r.dueOn)}{total > 0 ? `, ${done} of ${total} tasks done` : ''}</span>
                  <span className="ven-actions">
                    <label className="bud-sr" htmlFor={`mr-${r.id}`}>Status of {r.title}</label>
                    <select id={`mr-${r.id}`} className="bud-input ven-status" value={r.status} disabled={disabled} onChange={e => void inPlan(() => client.updateRock(r.id, { status: e.target.value as RockStatus }))}>
                      {(Object.keys(ROCK_STATUS_LABEL) as RockStatus[]).map(s => <option key={s} value={s}>{ROCK_STATUS_LABEL[s]}</option>)}
                    </select>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      );
    }
    if (seg === 'todos') {
      const week = lastWeeksTodos(live.todos, open?.heldOn ?? last);
      return (
        <>
          <p className="bud-hint">{week.total === 0 ? 'No to-dos were due in the last seven days.' : `${week.done} of ${week.total} to-dos due in the last seven days are done (${week.rate}%).`}</p>
          <TaskList tasks={live.todos} busy={disabled} noun="to-do" dueHint="Left blank, it is due in a week." onUpdate={updateTask} onAdd={body => planTask(() => client.createTodo(nodeId, body))} />
        </>
      );
    }
    if (seg === 'issues') {
      const openIssues = live.issues.filter(i => i.status === 'open');
      return (
        <>
          {openIssues.length === 0 ? <p className="dash-card-quiet">No open issues.</p> : (
            <ul className="ven-tree">
              {openIssues.map((i, n) => (
                <li key={i.id} className="ven-node">
                  <div className="ven-task-row">
                    <span className="ven-rank">{n + 1}</span>
                    <strong className="ven-rock-title">{i.title}</strong>
                    <span className="bud-hint">{i.horizon === 'short_term' ? 'Short-term' : 'Long-term'}</span>
                    <span className="ven-actions">
                      <a className="btn btn-secondary btn-sm" href={`/projects/${encodeURIComponent(nodeId)}/issues`}>Work on it</a>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-label={`Mark ${i.title} solved`} onClick={() => void inPlan(() => client.updateIssue(i.id, { status: 'solved' }), `Solved ${i.title}.`)}>Solved</button>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <form className="ven-form" onSubmit={e => { e.preventDefault(); void (async () => { if (await inPlan(() => client.createIssue(nodeId, { title: raise }), `Raised ${raise.trim()}.`)) setRaise(''); })(); }}>
            <label className="bud-field" htmlFor="ven-raise"><span>Raise an issue</span>
              <input id="ven-raise" className="bud-input" type="text" maxLength={200} value={raise} onChange={e => setRaise(e.target.value)} />
            </label>
            <div className="ven-form-actions"><button type="submit" className="btn btn-secondary btn-sm" disabled={disabled || raise.trim() === ''}>Raise</button></div>
          </form>
        </>
      );
    }
    if (seg === 'wrapup' && open) {
      const since = Date.parse(open.startedAt);
      const made = live.todos.filter(t => Date.parse(t.createdAt) >= since);
      const solved = live.issues.filter(i => i.status === 'solved' && i.solvedAt && Date.parse(i.solvedAt) >= since);
      return (
        <>
          <p className="bud-hint">New to-dos from this meeting: {made.length === 0 ? 'none' : made.map(t => `${t.title} (${PERSON_LABEL[t.owner]})`).join('; ')}.</p>
          <p className="bud-hint">Issues solved: {solved.length === 0 ? 'none' : solved.map(i => i.title).join('; ')}.</p>
        </>
      );
    }
    return null;
  }

  return (
    <ProjectsShell active="meeting" nodeId={nodeId}>
      <ProjectsGate load={load?.state === 'ok' && !node ? { state: 'error', message: 'No such business.' } : load} />
      {data && node && (
        <>
          <section className="dash-card" aria-labelledby="ven-meet-h">
            <div className="ven-head">
              <div>
                <h2 id="ven-meet-h" className="dash-card-title">{heading}: weekly meeting</h2>
                <p className="bud-hint">{open ? `Started ${dayLabel(open.startedAt)}. Notes are kept as you go; closing the meeting records where the plan stood.` : 'A short meeting that walks the plan in the same order every week.'}</p>
              </div>
              {!open && <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => void run(() => client.startMeeting(nodeId), 'Meeting started.')}>Start this week's meeting</button>}
              {open && !confirmDiscard && <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => setConfirmDiscard(true)}>Throw away</button>}
            </div>
            {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to hold a meeting.</p>}
            {confirmDiscard && open && (
              <div className="ven-confirm" role="alertdialog" aria-label="Throw away the meeting?">
                <span>Throw away this meeting and its notes? It is not recorded.</span>
                <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void (async () => { if (await run(() => client.discardMeeting(open.id), 'Meeting thrown away.')) { setConfirmDiscard(false); notesFor.current = null; } })()}>Throw away</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirmDiscard(false)}>Keep it</button>
              </div>
            )}
            {note && <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>{note.text}</p>}
            {liveError && <p className="bud-error" role="alert">{liveError}</p>}
          </section>

          {open && (
            <section className="dash-card" aria-labelledby="ven-part-h">
              <nav className="ven-steps" aria-label="Parts of the meeting">
                {SEGMENTS.map((s, n) => (
                  <button key={s.key} type="button" className={`ven-step-btn${s.key === segment ? ' is-active' : ''}`} aria-current={s.key === segment ? 'step' : undefined} disabled={busy} onClick={() => void go(s.key)}>
                    {n + 1}. {s.label}{(notes[s.key] ?? '') !== '' ? ' •' : ''}
                  </button>
                ))}
              </nav>
              <h2 id="ven-part-h" className="dash-card-title">{index + 1}. {SEGMENTS[index]!.label}</h2>
              <p className="bud-hint">{SEGMENTS[index]!.prompt}</p>
              {panel(segment)}
              <label className="bud-field" htmlFor="ven-note"><span>Notes for {SEGMENTS[index]!.label.toLowerCase()}</span>
                <textarea id="ven-note" className="bud-input ven-area" rows={3} maxLength={2000} value={notes[segment] ?? ''} disabled={disabled} onChange={e => setNotes({ ...notes, [segment]: e.target.value })} />
              </label>
              {segment === 'wrapup' && (
                <label className="bud-field" htmlFor="ven-rating"><span>Rate the meeting, 1 to 10</span>
                  <select id="ven-rating" className="bud-input ven-status" value={rating} onChange={e => setRating(Number(e.target.value))}>
                    {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
              )}
              <div className="ven-actions">
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || index === 0} onClick={() => void go(SEGMENTS[index - 1]!.key)}>Back</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || !changed(segment)} onClick={() => void saveCurrent()}>Save notes</button>
                {index < SEGMENTS.length - 1
                  ? <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void go(SEGMENTS[index + 1]!.key)}>Next</button>
                  : <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => void (async () => { if (await saveCurrent()) { await run(() => client.closeMeeting(open.id, rating), 'Meeting closed.'); notesFor.current = null; } })()}>Close the meeting</button>}
              </div>
            </section>
          )}

          {data.meetings.recent.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-past-h">
              <h2 id="ven-past-h" className="dash-card-title">Past meetings</h2>
              <ul className="ven-history">
                {data.meetings.recent.map(m => (
                  <li key={m.id}>
                    <span>{shortDay(m.heldOn)}</span>
                    <span className="bud-hint">Rated {m.rating}{m.snapshot ? `. ${snapshotSummary(m.snapshot)}.` : ''}</span>
                    <button type="button" className="btn btn-secondary btn-sm" aria-label={`${viewing === m.id ? 'Close' : 'View'} the meeting of ${shortDay(m.heldOn)}`} onClick={() => setViewing(viewing === m.id ? null : m.id)}>{viewing === m.id ? 'Close' : 'View'}</button>
                  </li>
                ))}
              </ul>
              {closed && <Past meeting={closed} />}
            </section>
          )}
        </>
      )}
    </ProjectsShell>
  );
}

export default function MeetingRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/meeting' });
  return <Meetings nodeId={nodeId} />;
}
