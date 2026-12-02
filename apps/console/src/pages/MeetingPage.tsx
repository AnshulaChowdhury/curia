// One business's meetings. The weekly meeting walks the plan in a fixed order (check-in, scorecard, rocks, headlines, to-dos,
// issues, wrap-up); a quarterly or yearly planning meeting looks back at a quarter and forward to the next (review, health
// check, vision, next quarter, issues, wrap-up). The plan's live numbers sit beside each part, a few changes can be made on the
// spot, and short notes are kept as you go. Closing takes a rating and records where the plan stood. A closed meeting is a
// record and never changes. Everything is plain text.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { TaskList, type Save } from './PlanParts.js';
import { HealthPanel, NextPanel, ReviewPanel, VisionPanel } from './PlanningParts.js';
import {
  HEALTH, KIND_LABEL, SEGMENTS_BY_KIND, isPlanning, meetingClient,
  type HealthComponent, type Meeting, type MeetingKind, type MeetingList, type MeetingSnapshot, type PlanningSnapshot, type Segment,
} from './meeting-data.js';
import { scorecardClient, type Scorecard } from './scorecard-data.js';
import { issuesClient, type Issue } from './issues-data.js';
import { PERSON_LABEL, ROCK_STATUS_LABEL, tractionClient, type GoalInput, type PlanTask, type RockInput, type RockStatus, type Traction, type TaskInput } from './traction-data.js';
import { ventureClient, type VentureLoad, type VentureNode, type VisionView } from './venture-data.js';
import { cellState, cellText, goalLabel, weekLabel, formatValue } from './scorecard-utils.js';
import { lastWeeksTodos, snapshotSummary } from './meeting-utils.js';
import { dayLabel, pathNames } from './venture-utils.js';
import { progressOf, shiftQuarterStart, shortDay, tasksOf } from './traction-utils.js';

export type MeetingPageClient = Pick<typeof meetingClient, 'loadMeetings' | 'startMeeting' | 'saveNotes' | 'closeMeeting' | 'discardMeeting'>
  & Pick<typeof ventureClient, 'loadNodes' | 'loadVision'> & Pick<typeof scorecardClient, 'loadScorecard'>
  & Pick<typeof tractionClient, 'loadTraction' | 'loadTodos' | 'updateRock' | 'updateGoal' | 'createRock' | 'createGoal' | 'carryRock' | 'updateTask' | 'createTodo'>
  & Pick<typeof issuesClient, 'loadIssues' | 'updateIssue' | 'createIssue'>;

const defaultClient: MeetingPageClient = { ...meetingClient, loadNodes: ventureClient.loadNodes, loadVision: ventureClient.loadVision, loadScorecard: scorecardClient.loadScorecard, ...tractionClient, ...issuesClient };

/** What the open meeting is shown beside, read fresh as things change. */
interface Live { card: Scorecard | null; plan: Traction | null; reviewed: Traction | null; next: Traction | null; vision: VisionView | null; todos: PlanTask[]; issues: Issue[] }
interface Loaded { meetings: MeetingList; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

/** A closed meeting laid out: what it saw, and what was said. */
function Past({ meeting }: { meeting: Meeting }) {
  const s = meeting.snapshot;
  const parts = SEGMENTS_BY_KIND[meeting.kind];
  return (
    <div className="ven-past">
      <p className="bud-hint">{KIND_LABEL[meeting.kind]}, held {shortDay(meeting.heldOn)}, rated {meeting.rating} out of 10.</p>
      {s && !isPlanning(s) && <WeeklyPast s={s} />}
      {s && isPlanning(s) && <PlanningPast s={s} />}
      {Object.keys(meeting.notes).length > 0 && (
        <>
          <h3 className="ven-sub">Notes</h3>
          <dl className="ven-notes">
            {parts.filter(seg => meeting.notes[seg.key]).map(seg => (<div key={seg.key}><dt>{seg.label}</dt><dd>{meeting.notes[seg.key]}</dd></div>))}
          </dl>
        </>
      )}
    </div>
  );
}

function ScorecardPast({ lines }: { lines: MeetingSnapshot['scorecard'] }) {
  if (lines.length === 0) return null;
  return (
    <>
      <h3 className="ven-sub">Scorecard</h3>
      <ul className="ven-history">
        {lines.map(r => (
          <li key={r.name}>
            <span>{r.name}</span>
            <span className="bud-hint">{r.value === null ? 'No number' : formatValue({ unit: r.unit as never, currency: r.currency }, r.value)}{r.onTrack === false ? ', off track' : r.onTrack === true ? ', on track' : ''}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function IssuesPast({ issues }: { issues: MeetingSnapshot['issues'] }) {
  return (
    <p className="bud-hint">
      {issues.solved.length > 0 ? `Issues solved: ${issues.solved.join('; ')}. ` : 'No issue was solved. '}
      {issues.raised} raised, {issues.openShortTerm} short-term and {issues.openLongTerm} long-term still open.
    </p>
  );
}

function WeeklyPast({ s }: { s: MeetingSnapshot }) {
  return (
    <>
      <ScorecardPast lines={s.scorecard} />
      <h3 className="ven-sub">Rocks</h3>
      <ul className="ven-history">
        {s.rocks.items.map(r => <li key={r.title}><span>{r.title}</span><span className="bud-hint">{ROCK_STATUS_LABEL[r.status as RockStatus] ?? r.status}, {r.tasksDone} of {r.tasksTotal} tasks done</span></li>)}
      </ul>
      <h3 className="ven-sub">To-dos and issues</h3>
      <p className="bud-hint">{s.todos.rate === null ? 'No to-dos were due.' : `${s.todos.done} of ${s.todos.total} to-dos done (${s.todos.rate}%).`}</p>
      <IssuesPast issues={s.issues} />
    </>
  );
}

function PlanningPast({ s }: { s: PlanningSnapshot }) {
  return (
    <>
      <h3 className="ven-sub">Quarter reviewed ({shortDay(s.reviewed.start)} to {shortDay(s.reviewed.end)})</h3>
      <ul className="ven-history">
        {s.rocks.map(r => <li key={r.title}><span>{r.title}</span><span className="bud-hint">{ROCK_STATUS_LABEL[r.status as RockStatus] ?? r.status}{r.carried ? ', carried on' : ''}</span></li>)}
      </ul>
      {s.goals && (
        <>
          <h3 className="ven-sub">Goals of the year</h3>
          <ul className="ven-history">{s.goals.reviewed.map(g => <li key={g.title}><span>{g.title}</span><span className="bud-hint">{g.status}</span></li>)}</ul>
          {s.goals.next.length > 0 && <p className="bud-hint">Set for the next year: {s.goals.next.map(g => g.title).join('; ')}.</p>}
        </>
      )}
      <h3 className="ven-sub">Set for the next quarter ({shortDay(s.next.start)} to {shortDay(s.next.end)})</h3>
      <ul className="ven-history">{s.nextRocks.map(r => <li key={r.title}><span>{r.title}</span><span className="bud-hint">{PERSON_LABEL[r.owner as 'owner' | 'curia'] ?? r.owner}{r.carried ? ', carried on' : ''}</span></li>)}</ul>
      <h3 className="ven-sub">Health check</h3>
      <ul className="ven-history">{HEALTH.map(h => <li key={h.key}><span>{h.label}</span><span className="bud-hint">{s.health[h.key]} of 5</span></li>)}</ul>
      <p className="bud-hint">{s.vision.version === null ? 'No vision had been adopted.' : `Vision version ${s.vision.version} was in force${s.vision.hasDraft ? ', with a draft in progress' : ''}.`}</p>
      <ScorecardPast lines={s.scorecard} />
      <IssuesPast issues={s.issues} />
    </>
  );
}

export function Meetings({ nodeId, client = defaultClient }: { nodeId: string; client?: MeetingPageClient }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [segment, setSegment] = useState<Segment>('checkin');
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<Segment, string>>>>({});
  const [rating, setRating] = useState(8);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [lastQuarter, setLastQuarter] = useState(false);
  const [raise, setRaise] = useState('');
  const asked = useRef(0);

  const loadLive = useCallback(async (m: Meeting) => {
    const planning = m.kind !== 'weekly';
    const reviewedStart = m.quarterStart;
    const [card, plan, reviewed, next, vision, todos, issues] = await Promise.all([
      planning ? null : client.loadScorecard(nodeId),
      planning ? null : client.loadTraction(nodeId),
      planning && reviewedStart ? client.loadTraction(nodeId, reviewedStart) : null,
      planning && reviewedStart ? client.loadTraction(nodeId, shiftQuarterStart(reviewedStart, 1)) : null,
      planning ? client.loadVision(nodeId) : null,
      client.loadTodos(nodeId),
      client.loadIssues(nodeId),
    ]);
    const all = [card, plan, reviewed, next, vision, todos, issues];
    if (all.some(r => r !== null && r.state !== 'ok')) {
      setLive(null);
      setLiveError('Could not load the plan for the meeting.');
      return;
    }
    setLiveError(null);
    setLive({
      card: card?.state === 'ok' ? card.data.card : null, plan: plan?.state === 'ok' ? plan.data.traction : null,
      reviewed: reviewed?.state === 'ok' ? reviewed.data.traction : null, next: next?.state === 'ok' ? next.data.traction : null,
      vision: vision?.state === 'ok' ? vision.data.vision : null,
      todos: todos?.state === 'ok' ? todos.data.todos : [], issues: issues?.state === 'ok' ? issues.data.issues : [],
    });
  }, [client, nodeId]);

  // Only the latest answer is applied.
  const refresh = useCallback(async (): Promise<void> => {
    const mine = ++asked.current;
    const [meetings, nodes] = await Promise.all([client.loadMeetings(nodeId), client.loadNodes()]);
    if (asked.current !== mine) return;
    if (meetings.state !== 'ok') { setLoad(meetings); return; }
    if (nodes.state !== 'ok') { setLoad(nodes); return; }
    setLoad({ state: 'ok', data: { meetings: meetings.data, nodes: nodes.data } });
    // The notes on screen are a draft that starts from what was saved, once for each meeting.
    setDrafts(prev => {
      const next = { ...prev };
      for (const m of meetings.data.open) if (!(m.id in next)) next[m.id] = { ...m.notes };
      return next;
    });
    const current = meetings.data.open.find(m => m.id === activeId) ?? meetings.data.open[0] ?? null;
    if (current && current.id !== activeId) { setActiveId(current.id); setSegment('checkin'); }
    if (!current) { setActiveId(null); setLive(null); return; }
    await loadLive(current);
  }, [client, nodeId, loadLive, activeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const archived = node?.archivedAt != null;
  const open = data?.meetings.open.find(m => m.id === activeId) ?? data?.meetings.open[0] ?? null;
  const disabled = busy || archived;
  const notes = (open && drafts[open.id]) || {};
  const changed = (seg: Segment) => !!open && (notes[seg] ?? '') !== (open.notes[seg] ?? '');
  const parts = open ? SEGMENTS_BY_KIND[open.kind] : [];

  /** Run a change; the server's words go in the note. Returns whether it worked. */
  async function run(work: () => Promise<unknown>, done?: string, reload: 'all' | 'plan' = 'all'): Promise<boolean> {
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
    if (reload === 'all') await refresh(); else if (open) await loadLive(open);
    return true;
  }
  /** What changes on the spot in the plan is read again, not the meeting itself. */
  const inPlan = (work: () => Promise<unknown>, done?: string) => run(work, done, 'plan');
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
    if (open) await loadLive(open);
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
  async function start(kind: MeetingKind) {
    let review: string | undefined;
    if (kind !== 'weekly' && lastQuarter) {
      const here = await client.loadTraction(nodeId);
      if (here.state === 'ok') review = shiftQuarterStart(here.data.traction.quarter.start, -1);
    }
    if (await run(() => client.startMeeting(nodeId, kind, review), `${KIND_LABEL[kind]} started.`)) { setSegment('checkin'); setActiveId(null); }
  }

  const index = Math.max(0, parts.findIndex(s => s.key === segment));
  const current = parts[index];
  const heading = data ? pathNames(data.nodes, nodeId).join(' / ') : 'Meeting';
  const closed = viewing ? data?.meetings.recent.find(m => m.id === viewing) ?? null : null;
  const unrated = open && open.kind !== 'weekly' ? HEALTH.filter(h => open.health[h.key] === undefined).map(h => h.label) : [];
  const openKinds = new Set(data?.meetings.open.map(m => m.kind));

  function panel(seg: Segment) {
    if (!live || !open) return null;
    if (seg === 'scorecard' && live.card) {
      const card = live.card;
      const last = card.weeks[card.weeks.length - 1]!;
      const before = card.weeks[card.weeks.length - 2];
      const rows = card.rows.filter(r => r.archivedAt === null);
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
    if (seg === 'rocks' && live.plan) {
      const plan = live.plan;
      return plan.rocks.length === 0 ? <p className="dash-card-quiet">No rocks this quarter. Add them on the Rocks tab.</p> : (
        <ul className="ven-tree">
          {plan.rocks.map((r) => {
            const { done, total } = progressOf(tasksOf(plan.tasks, { rockId: r.id }));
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
      const week = lastWeeksTodos(live.todos, open.heldOn);
      return (
        <>
          <p className="bud-hint">{week.total === 0 ? 'No to-dos were due in the last seven days.' : `${week.done} of ${week.total} to-dos due in the last seven days are done (${week.rate}%).`}</p>
          <TaskList tasks={live.todos} busy={disabled} noun="to-do" dueHint="Left blank, it is due in a week." onUpdate={updateTask} onAdd={body => planTask(() => client.createTodo(nodeId, body))} />
        </>
      );
    }
    if (seg === 'review' && live.reviewed && live.next) {
      return (
        <ReviewPanel
          kind={open.kind} reviewed={live.reviewed} next={live.next} busy={disabled}
          onRockStatus={(id, status) => void inPlan(() => client.updateRock(id, { status }))}
          onCarry={id => void inPlan(async () => { const r = await client.carryRock(id); return r; }, 'Carried on into the next quarter.')}
          onGoalStatus={(id, status) => void inPlan(() => client.updateGoal(id, { status }))}
        />
      );
    }
    if (seg === 'health') {
      return <HealthPanel health={open.health} busy={disabled} onRate={(component: HealthComponent, value) => void run(() => client.saveNotes(open.id, undefined, { [component]: value }))} />;
    }
    if (seg === 'vision') return <VisionPanel nodeId={nodeId} vision={live.vision} />;
    if (seg === 'next' && live.reviewed && live.next) {
      return (
        <NextPanel
          kind={open.kind} reviewed={live.reviewed} next={live.next} busy={disabled}
          onAddRock={(body: RockInput) => planTask(() => client.createRock(nodeId, body))}
          onAddGoal={(body: GoalInput) => planTask(() => client.createGoal(nodeId, body))}
        />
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
    if (seg === 'wrapup') {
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
                <h2 id="ven-meet-h" className="dash-card-title">{heading}: meetings</h2>
                <p className="bud-hint">{open ? `${KIND_LABEL[open.kind]}, started ${dayLabel(open.startedAt)}. Notes are kept as you go; closing records where the plan stood.` : 'A short weekly meeting walks the plan in the same order every week; planning looks back at a quarter and forward to the next.'}</p>
              </div>
              {open && !confirmDiscard && <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => setConfirmDiscard(true)}>Throw away</button>}
            </div>
            <div className="ven-actions" role="group" aria-label="Start a meeting">
              <button type="button" className="btn btn-primary btn-sm" disabled={disabled || openKinds.has('weekly')} onClick={() => void start('weekly')}>Start this week's meeting</button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || openKinds.has('quarterly')} onClick={() => void start('quarterly')}>Start quarterly planning</button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || openKinds.has('annual')} onClick={() => void start('annual')}>Start yearly planning</button>
              <label className="ven-check"><input type="checkbox" checked={lastQuarter} onChange={e => setLastQuarter(e.target.checked)} /> Review last quarter (planning held early in a new one)</label>
            </div>
            {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to hold a meeting.</p>}
            {data.meetings.open.length > 1 && (
              <div className="ven-actions" role="group" aria-label="Meetings in progress">
                {data.meetings.open.map(m => (
                  <button key={m.id} type="button" className={`ven-step-btn${m.id === open?.id ? ' is-active' : ''}`} disabled={busy} onClick={() => { if (m.id !== open?.id) { setActiveId(m.id); setSegment('checkin'); void loadLive(m); } }}>{KIND_LABEL[m.kind]}</button>
                ))}
              </div>
            )}
            {confirmDiscard && open && (
              <div className="ven-confirm" role="alertdialog" aria-label="Throw away the meeting?">
                <span>Throw away this meeting and its notes? It is not recorded.</span>
                <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void (async () => { if (await run(() => client.discardMeeting(open.id), 'Meeting thrown away.')) { setConfirmDiscard(false); setActiveId(null); } })()}>Throw away</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirmDiscard(false)}>Keep it</button>
              </div>
            )}
            {note && <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>{note.text}</p>}
            {liveError && <p className="bud-error" role="alert">{liveError}</p>}
          </section>

          {open && current && (
            <section className="dash-card" aria-labelledby="ven-part-h">
              <nav className="ven-steps" aria-label="Parts of the meeting">
                {parts.map((s, n) => (
                  <button key={s.key} type="button" className={`ven-step-btn${s.key === segment ? ' is-active' : ''}`} aria-current={s.key === segment ? 'step' : undefined} disabled={busy} onClick={() => void go(s.key)}>
                    {n + 1}. {s.label}{(notes[s.key] ?? '') !== '' ? ' •' : ''}
                  </button>
                ))}
              </nav>
              <h2 id="ven-part-h" className="dash-card-title">{index + 1}. {current.label}</h2>
              <p className="bud-hint">{current.prompt}</p>
              {panel(current.key)}
              <label className="bud-field" htmlFor="ven-note"><span>Notes for {current.label.toLowerCase()}</span>
                <textarea id="ven-note" className="bud-input ven-area" rows={3} maxLength={2000} value={notes[current.key] ?? ''} disabled={disabled} onChange={e => setDrafts({ ...drafts, [open.id]: { ...notes, [current.key]: e.target.value } })} />
              </label>
              {current.key === 'wrapup' && (
                <>
                  <label className="bud-field" htmlFor="ven-rating"><span>Rate the meeting, 1 to 10</span>
                    <select id="ven-rating" className="bud-input ven-status" value={rating} onChange={e => setRating(Number(e.target.value))}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                  {unrated.length > 0 && <p className="bud-hint" role="status">Still to rate in the health check: {unrated.join(', ')}.</p>}
                </>
              )}
              <div className="ven-actions">
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || index === 0} onClick={() => void go(parts[index - 1]!.key)}>Back</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || !changed(current.key)} onClick={() => void saveCurrent()}>Save notes</button>
                {index < parts.length - 1
                  ? <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void go(parts[index + 1]!.key)}>Next</button>
                  : <button type="button" className="btn btn-primary btn-sm" disabled={disabled || unrated.length > 0} onClick={() => void (async () => { if (await saveCurrent()) { await run(() => client.closeMeeting(open.id, rating), 'Meeting closed.'); setActiveId(null); } })()}>Close the meeting</button>}
              </div>
            </section>
          )}

          {data.meetings.recent.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-past-h">
              <h2 id="ven-past-h" className="dash-card-title">Past meetings</h2>
              <ul className="ven-history">
                {data.meetings.recent.map(m => (
                  <li key={m.id}>
                    <span>{shortDay(m.heldOn)}{m.kind === 'weekly' ? '' : `, ${KIND_LABEL[m.kind].toLowerCase()}`}</span>
                    <span className="bud-hint">Rated {m.rating}{m.snapshot ? `. ${snapshotSummary(m.snapshot)}.` : ''}</span>
                    <button type="button" className="btn btn-secondary btn-sm" aria-label={`${viewing === m.id ? 'Close' : 'View'} the meeting of ${shortDay(m.heldOn)}${m.kind === 'weekly' ? '' : `, ${KIND_LABEL[m.kind].toLowerCase()}`}`} onClick={() => setViewing(viewing === m.id ? null : m.id)}>{viewing === m.id ? 'Close' : 'View'}</button>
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
