// One business's issues list: problems and chances, worked through in three steps (identify what it is and what is behind
// it, discuss it, solve it), short-term ones first and long-term ones kept for later. An issue is solved or dropped, never
// deleted, and can be handed up to the business above. To-dos made here are worked by hand: nothing in Curia runs them
// (ADR-086). Everything is plain text. The server decides what is stored; this page says what happened.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { PersonSelect, TaskList, type Save } from './PlanParts.js';
import { HORIZON_LABEL, issuesClient, type Issue, type IssueHorizon, type IssueInput } from './issues-data.js';
import { tractionClient, type Person, type TaskInput } from './traction-data.js';
import type { VentureLoad, VentureNode } from './venture-data.js';
import { dayLabel, pathNames } from './venture-utils.js';

export type IssuesPageClient = Pick<typeof issuesClient, 'loadIssues' | 'createIssue' | 'updateIssue' | 'moveIssue' | 'escalateIssue' | 'createIssueTodo'>
  & Pick<typeof tractionClient, 'updateTask'>;

interface Loaded { issues: Issue[]; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const defaultClient: IssuesPageClient = { ...issuesClient, updateTask: tractionClient.updateTask };

function RaiseForm({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: Save<IssueInput>; onCancel: () => void }) {
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [horizon, setHorizon] = useState<IssueHorizon>('short_term');
  const [raisedBy, setRaisedBy] = useState<Person>('owner');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    setError(await onSubmit({ title, detail, horizon, raisedBy }));
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-t`}><span>Issue</span>
        <input id={`${id}-t`} className="bud-input" type="text" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <label className="bud-field" htmlFor={`${id}-h`}><span>Kind</span>
        <select id={`${id}-h`} className="bud-input" value={horizon} onChange={e => setHorizon(e.target.value as IssueHorizon)}>
          {(Object.keys(HORIZON_LABEL) as IssueHorizon[]).map(h => <option key={h} value={h}>{HORIZON_LABEL[h]}</option>)}
        </select>
      </label>
      <PersonSelect label="Raised by" value={raisedBy} onChange={setRaisedBy} />
      <label className="bud-field ven-wide" htmlFor={`${id}-d`}><span>What is happening</span>
        <textarea id={`${id}-d`} className="bud-input ven-area" rows={3} maxLength={2000} value={detail} onChange={e => setDetail(e.target.value)} />
      </label>
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || title.trim() === ''}>Raise issue</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

/** The three steps for one issue, as fields to fill in, and what can be done with it. */
function Working({ issue, busy, parentName, onSave, onStatus, onHorizon, onEscalate, onAddTodo, onUpdateTask }: {
  issue: Issue; busy: boolean; parentName: string | null;
  onSave: Save<IssueInput>; onStatus: (s: 'solved' | 'dropped' | 'open') => void; onHorizon: (h: IssueHorizon) => void; onEscalate: () => void;
  onAddTodo: Save<TaskInput>; onUpdateTask: Save<{ taskId: string; patch: TaskInput }>;
}) {
  const [title, setTitle] = useState(issue.title);
  const [detail, setDetail] = useState(issue.detail);
  const [rootCause, setRootCause] = useState(issue.rootCause);
  const [discussion, setDiscussion] = useState(issue.discussion);
  const [solution, setSolution] = useState(issue.solution);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const open = issue.status === 'open';
  const changed = title !== issue.title || detail !== issue.detail || rootCause !== issue.rootCause || discussion !== issue.discussion || solution !== issue.solution;
  const area = (key: string, label: string, value: string, set: (v: string) => void, max: number) => (
    <label className="bud-field" htmlFor={`${id}-${key}`}><span>{label}</span>
      <textarea id={`${id}-${key}`} className="bud-input ven-area" rows={2} maxLength={max} value={value} disabled={!open} onChange={e => set(e.target.value)} />
    </label>
  );
  return (
    <div className="ven-working">
      <fieldset className="ven-step"><legend>1. Identify</legend>
        <label className="bud-field" htmlFor={`${id}-title`}><span>Issue</span>
          <input id={`${id}-title`} className="bud-input" type="text" maxLength={200} value={title} disabled={!open} onChange={e => setTitle(e.target.value)} />
        </label>
        {area('detail', 'What is happening', detail, setDetail, 2000)}
        {area('root', 'What is behind it', rootCause, setRootCause, 1000)}
      </fieldset>
      <fieldset className="ven-step"><legend>2. Discuss</legend>
        {area('discussion', 'What was said', discussion, setDiscussion, 2000)}
      </fieldset>
      <fieldset className="ven-step"><legend>3. Solve</legend>
        {area('solution', 'What was decided', solution, setSolution, 1000)}
        <TaskList tasks={issue.todos} busy={busy || !open} noun="to-do" dueHint="Left blank, it is due in a week." onAdd={onAddTodo} onUpdate={onUpdateTask} />
      </fieldset>
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="ven-actions">
        {open ? (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !changed || title.trim() === ''} onClick={() => void (async () => setError(await onSave({ title, detail, rootCause, discussion, solution })))()}>Save</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onStatus('solved')}>Mark solved</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onStatus('dropped')}>Drop</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onHorizon(issue.horizon === 'short_term' ? 'long_term' : 'short_term')}>
              Move to {issue.horizon === 'short_term' ? 'long-term' : 'short-term'}
            </button>
            {parentName && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onEscalate}>Hand up to {parentName}</button>}
          </>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onStatus('open')}>Reopen</button>
        )}
      </div>
    </div>
  );
}

export function Issues({ nodeId, client = defaultClient }: { nodeId: string; client?: IssuesPageClient }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [busy, setBusy] = useState(false);
  const [raising, setRaising] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadIssues(nodeId);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const archived = node?.archivedAt != null;
  const parent = node?.parentId ? data?.nodes.find(n => n.id === node.parentId && n.archivedAt === null) ?? null : null;
  const openIssues = data?.issues.filter(i => i.status === 'open') ?? [];
  const finished = data?.issues.filter(i => i.status !== 'open') ?? [];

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

  const updateTask: Save<{ taskId: string; patch: TaskInput }> = ({ taskId, patch }) => change(() => client.updateTask(taskId, patch));

  const renderIssue = (issue: Issue, place: number | null) => {
    const expanded = openId === issue.id;
    const list = openIssues.filter(i => i.horizon === issue.horizon);
    return (
      <li key={issue.id} className={`ven-node${issue.status !== 'open' ? ' is-archived' : ''}`}>
        <div className="ven-task-row">
          {place !== null && <span className="ven-rank" aria-label={`Number ${place}`}>{place}</span>}
          <strong className="ven-rock-title">{issue.title}</strong>
          <span className="ven-kind">{issue.raisedBy === 'curia' ? 'Raised by Curia' : 'Raised by me'}</span>
          {issue.status !== 'open' && <span className="ven-kind">{issue.status === 'solved' ? `Solved ${dayLabel(issue.solvedAt)}` : 'Dropped'}</span>}
          {issue.todos.length > 0 && <span className="bud-hint">{issue.todos.length} to-do{issue.todos.length === 1 ? '' : 's'} open</span>}
          <span className="ven-actions">
            {issue.status === 'open' && (
              <>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || archived || list[0]?.id === issue.id} aria-label={`Move ${issue.title} up`} onClick={() => void inline(() => client.moveIssue(issue.id, 'up'))}>Up</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy || archived || list[list.length - 1]?.id === issue.id} aria-label={`Move ${issue.title} down`} onClick={() => void inline(() => client.moveIssue(issue.id, 'down'))}>Down</button>
              </>
            )}
            <button type="button" className="btn btn-secondary btn-sm" aria-expanded={expanded} aria-label={`${expanded ? 'Close' : issue.status === 'open' ? 'Work on' : 'Open'} ${issue.title}`} onClick={() => setOpenId(expanded ? null : issue.id)}>
              {expanded ? 'Close' : issue.status === 'open' ? 'Work on it' : 'Open'}
            </button>
          </span>
        </div>
        {!expanded && issue.detail !== '' && <p className="bud-hint ven-task-notes">{issue.detail}</p>}
        {expanded && (
          <Working
            key={`${issue.id}-${issue.status}`} issue={issue} busy={busy || archived} parentName={parent?.name ?? null}
            onSave={body => change(() => client.updateIssue(issue.id, body), `Saved ${issue.title}.`)}
            onStatus={s => void inline(() => client.updateIssue(issue.id, { status: s }), s === 'solved' ? `Solved ${issue.title}.` : s === 'dropped' ? `Dropped ${issue.title}.` : `Reopened ${issue.title}.`)}
            onHorizon={h => void inline(() => client.updateIssue(issue.id, { horizon: h }), `Moved ${issue.title} to ${HORIZON_LABEL[h].toLowerCase()}.`)}
            onEscalate={() => void inline(async () => { await client.escalateIssue(issue.id); setOpenId(null); }, `Handed ${issue.title} up to ${parent?.name ?? 'the business above'}.`)}
            onAddTodo={body => change(() => client.createIssueTodo(issue.id, body))}
            onUpdateTask={updateTask}
          />
        )}
      </li>
    );
  };

  const kinds: IssueHorizon[] = ['short_term', 'long_term'];
  return (
    <ProjectsShell active="issues" nodeId={nodeId}>
      <ProjectsGate load={load?.state === 'ok' && !node ? { state: 'error', message: 'No such business.' } : load} />
      {data && node && (
        <>
          <section className="dash-card" aria-labelledby="ven-issues-h">
            <div className="ven-head">
              <div>
                <h2 id="ven-issues-h" className="dash-card-title">{pathNames(data.nodes, nodeId).join(' / ')}: issues</h2>
                <p className="bud-hint">Work each one in three steps: identify it, discuss it, solve it. The one at the top is looked at first.</p>
              </div>
              {!raising && <button type="button" className="btn btn-primary btn-sm" disabled={busy || archived} onClick={() => setRaising(true)}>Raise an issue</button>}
            </div>
            {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to change its issues.</p>}
            {raising && (
              <RaiseForm
                busy={busy || archived} onCancel={() => setRaising(false)}
                onSubmit={async body => {
                  const failed = await change(() => client.createIssue(nodeId, body), `Raised ${body.title?.trim() ?? 'the issue'}.`);
                  if (!failed) setRaising(false);
                  return failed;
                }}
              />
            )}
            {note && <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>{note.text}</p>}
          </section>

          {kinds.map(kind => {
            const here = openIssues.filter(i => i.horizon === kind);
            return (
              <section key={kind} className="dash-card" aria-labelledby={`ven-${kind}-h`}>
                <h2 id={`ven-${kind}-h`} className="dash-card-title">{HORIZON_LABEL[kind]}</h2>
                {here.length === 0 ? <p className="dash-card-quiet">Nothing open.</p> : <ul className="ven-tree">{here.map((i, n) => renderIssue(i, n + 1))}</ul>}
              </section>
            );
          })}

          {finished.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-finished-h">
              <h2 id="ven-finished-h" className="dash-card-title">Solved or dropped lately</h2>
              <p className="bud-hint">The last three months.</p>
              <ul className="ven-tree">{finished.map(i => renderIssue(i, null))}</ul>
            </section>
          )}
        </>
      )}
    </ProjectsShell>
  );
}

export default function IssuesRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/issues' });
  return <Issues nodeId={nodeId} />;
}
