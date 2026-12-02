// One business's plan for a quarter: its goals for the year, and its rocks (the 90-day priorities), each with its tasks.
// Rocks of the businesses under it show below, read-only. The tasks made here are worked by hand: nothing in Curia wakes
// or runs them (ADR-086). Everything is plain text. The server decides what is stored; this page says what happened.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { PersonSelect, TaskList, type Save } from './PlanParts.js';
import {
  GOAL_STATUS_LABEL, PERSON_LABEL, ROCK_STATUS_LABEL, tractionClient,
  type Goal, type GoalInput, type GoalStatus, type Person, type Rock, type RockInput, type RockStatus, type TaskInput, type Traction,
} from './traction-data.js';
import type { VentureLoad, VentureNode } from './venture-data.js';
import { groupRocks, openGoals, progressOf, quarterLabel, shiftQuarterStart, shortDay, tasksOf } from './traction-utils.js';
import { pathNames } from './venture-utils.js';

export type RocksClient = Pick<typeof tractionClient,
  'loadTraction' | 'createGoal' | 'updateGoal' | 'createRock' | 'updateRock' | 'createRockTask' | 'createGoalTask' | 'updateTask'>;

interface Loaded { traction: Traction; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

function GoalForm({ initial, busy, onSubmit, onCancel, submit }: { initial?: Goal; busy: boolean; onSubmit: Save<GoalInput>; onCancel: () => void; submit: string }) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [doneDefinition, setDone] = useState(initial?.doneDefinition ?? '');
  const [owner, setOwner] = useState<Person>(initial?.owner ?? 'owner');
  const [targetDate, setTarget] = useState(initial?.targetDate ?? '');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    setError(await onSubmit({ title, doneDefinition, owner, targetDate }));
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-t`}><span>Goal</span>
        <input id={`${id}-t`} className="bud-input" type="text" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <PersonSelect label="Who" value={owner} onChange={setOwner} />
      <label className="bud-field" htmlFor={`${id}-d`}><span>Meet it by</span>
        <input id={`${id}-d`} className="bud-input" type="date" required value={targetDate} onChange={e => setTarget(e.target.value)} />
      </label>
      <label className="bud-field ven-wide" htmlFor={`${id}-n`}><span>What done looks like</span>
        <textarea id={`${id}-n`} className="bud-input ven-area" rows={2} maxLength={1000} value={doneDefinition} onChange={e => setDone(e.target.value)} />
      </label>
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || title.trim() === '' || targetDate === ''}>{submit}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

function RockForm({ initial, quarter, goals, busy, onSubmit, onCancel, submit }: {
  initial?: Rock; quarter: { start: string; end: string }; goals: Goal[]; busy: boolean; onSubmit: Save<RockInput>; onCancel: () => void; submit: string;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [doneDefinition, setDone] = useState(initial?.doneDefinition ?? '');
  const [owner, setOwner] = useState<Person>(initial?.owner ?? 'owner');
  const [goalId, setGoalId] = useState(initial?.goalId ?? '');
  const [dueOn, setDueOn] = useState(initial?.dueOn ?? quarter.end);
  const [company, setCompany] = useState(initial?.isCompanyRock ?? false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    const body: RockInput = { title, doneDefinition, owner, isCompanyRock: company, goalId: goalId === '' ? null : goalId, dueOn };
    if (!initial) body.quarterStart = quarter.start;
    setError(await onSubmit(body));
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-t`}><span>Rock</span>
        <input id={`${id}-t`} className="bud-input" type="text" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <PersonSelect label="Who" value={owner} onChange={setOwner} />
      <label className="bud-field" htmlFor={`${id}-g`}><span>Towards goal</span>
        <select id={`${id}-g`} className="bud-input" value={goalId} onChange={e => setGoalId(e.target.value)}>
          <option value="">None</option>
          {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
        </select>
      </label>
      <label className="bud-field" htmlFor={`${id}-d`}><span>Due</span>
        <input id={`${id}-d`} className="bud-input" type="date" min={quarter.start} max={quarter.end} required value={dueOn} onChange={e => setDueOn(e.target.value)} />
      </label>
      <label className="ven-check ven-wide"><input type="checkbox" checked={company} onChange={e => setCompany(e.target.checked)} /> A priority for the whole business</label>
      <label className="bud-field ven-wide" htmlFor={`${id}-n`}><span>What done looks like</span>
        <textarea id={`${id}-n`} className="bud-input ven-area" rows={2} maxLength={1000} value={doneDefinition} onChange={e => setDone(e.target.value)} />
      </label>
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || title.trim() === '' || dueOn === ''}>{submit}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

export function Rocks({ nodeId, client = tractionClient }: { nodeId: string; client?: RocksClient }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [quarter, setQuarter] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [addingGoal, setAddingGoal] = useState(false);
  const [addingRock, setAddingRock] = useState(false);
  const [editingGoal, setEditingGoal] = useState<string | null>(null);
  const [editingRock, setEditingRock] = useState<string | null>(null);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadTraction(nodeId, quarter);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId, quarter]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const traction = data?.traction ?? null;
  const archived = data?.nodes.find(n => n.id === nodeId)?.archivedAt != null;
  const disabled = busy || archived;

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
  const inline = async (work: () => Promise<unknown>) => {
    const failed = await change(work);
    if (failed) setNote({ kind: 'error', text: failed });
  };

  const updateTask: Save<{ taskId: string; patch: TaskInput }> = ({ taskId, patch }) => change(() => client.updateTask(taskId, patch));

  const title = data ? pathNames(data.nodes, nodeId).join(' / ') : 'Plan';
  const { company, individual } = traction ? groupRocks(traction.rocks) : { company: [], individual: [] };

  // A function that returns elements, not a component: a component defined here would be a new one on every render and
  // would lose what is typed into its forms.
  const renderRock = (rock: Rock) => {
    const tasks = traction ? tasksOf(traction.tasks, { rockId: rock.id }) : [];
    const goalName = traction?.goals.find(g => g.id === rock.goalId)?.title;
    const { done, total } = progressOf(tasks);
    return (
      <li key={rock.id} className={`ven-rock${rock.status === 'dropped' ? ' is-finished' : ''}`}>
        <div className="ven-task-row">
          <strong className="ven-rock-title">{rock.title}</strong>
          <span className="ven-kind">{PERSON_LABEL[rock.owner]}</span>
          <span className="bud-hint">Due {shortDay(rock.dueOn)}</span>
          {goalName && <span className="bud-hint">Towards {goalName}</span>}
          {total > 0 && <span className="bud-hint">{done} of {total} tasks done</span>}
          <span className="ven-actions">
            <label className="bud-sr" htmlFor={`rs-${rock.id}`}>Status of {rock.title}</label>
            <select
              id={`rs-${rock.id}`} className="bud-input ven-status" value={rock.status} disabled={disabled}
              onChange={e => void inline(() => client.updateRock(rock.id, { status: e.target.value as RockStatus }))}
            >
              {(Object.keys(ROCK_STATUS_LABEL) as RockStatus[]).map(s => <option key={s} value={s}>{ROCK_STATUS_LABEL[s]}</option>)}
            </select>
            <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-label={`Edit ${rock.title}`} onClick={() => setEditingRock(editingRock === rock.id ? null : rock.id)}>Edit</button>
          </span>
        </div>
        {rock.doneDefinition !== '' && <p className="bud-hint">Done when: {rock.doneDefinition}</p>}
        {editingRock === rock.id && traction && (
          <RockForm
            initial={rock} quarter={traction.quarter} goals={openGoals(traction.goals)} busy={disabled} submit="Save" onCancel={() => setEditingRock(null)}
            onSubmit={async body => {
              const failed = await change(() => client.updateRock(rock.id, body), `Saved ${body.title ?? rock.title}.`);
              if (!failed) setEditingRock(null);
              return failed;
            }}
          />
        )}
        <TaskList tasks={tasks} busy={disabled} noun="task" onUpdate={updateTask} onAdd={body => change(() => client.createRockTask(rock.id, body))} />
      </li>
    );
  };

  return (
    <ProjectsShell active="rocks" nodeId={nodeId}>
      <ProjectsGate load={load?.state === 'ok' && !traction ? { state: 'error', message: 'No such business.' } : load} />
      {traction && data && (
        <>
          <section className="dash-card" aria-labelledby="ven-plan-h">
            <div className="ven-head">
              <div>
                <h2 id="ven-plan-h" className="dash-card-title">{title}</h2>
                <p className="bud-hint">Rocks for {quarterLabel(traction.quarter)}. Tasks here are worked by hand: nothing starts one for you.</p>
              </div>
              <div className="ven-actions" role="group" aria-label="Quarter">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuarter(shiftQuarterStart(traction.quarter.start, -1))}>Previous quarter</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuarter(undefined)}>This quarter</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuarter(shiftQuarterStart(traction.quarter.start, 1))}>Next quarter</button>
              </div>
            </div>
            {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to change its plan.</p>}
            {note && <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>{note.text}</p>}
          </section>

          <section className="dash-card" aria-labelledby="ven-goals-h">
            <div className="ven-head">
              <h2 id="ven-goals-h" className="dash-card-title">Goals for the year</h2>
              {!addingGoal && <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => setAddingGoal(true)}>Add a goal</button>}
            </div>
            {addingGoal && (
              <GoalForm
                busy={disabled} submit="Add goal" onCancel={() => setAddingGoal(false)}
                onSubmit={async body => {
                  const failed = await change(() => client.createGoal(nodeId, body), `Added ${body.title?.trim() ?? 'the goal'}.`);
                  if (!failed) setAddingGoal(false);
                  return failed;
                }}
              />
            )}
            {traction.goals.length === 0 ? <p className="dash-card-quiet">No goals yet.</p> : (
              <ul className="ven-tree">
                {traction.goals.map(g => (
                  <li key={g.id} className={`ven-node${g.status === 'dropped' ? ' is-archived' : ''}`}>
                    <div className="ven-task-row">
                      <strong className="ven-rock-title">{g.title}</strong>
                      <span className="ven-kind">{PERSON_LABEL[g.owner]}</span>
                      <span className="bud-hint">By {shortDay(g.targetDate)}</span>
                      <span className="ven-actions">
                        <label className="bud-sr" htmlFor={`gs-${g.id}`}>Status of {g.title}</label>
                        <select
                          id={`gs-${g.id}`} className="bud-input ven-status" value={g.status} disabled={disabled}
                          onChange={e => void inline(() => client.updateGoal(g.id, { status: e.target.value as GoalStatus }))}
                        >
                          {(Object.keys(GOAL_STATUS_LABEL) as GoalStatus[]).map(s => <option key={s} value={s}>{GOAL_STATUS_LABEL[s]}</option>)}
                        </select>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} aria-label={`Edit ${g.title}`} onClick={() => setEditingGoal(editingGoal === g.id ? null : g.id)}>Edit</button>
                      </span>
                    </div>
                    {g.doneDefinition !== '' && <p className="bud-hint">Done when: {g.doneDefinition}</p>}
                    {editingGoal === g.id && (
                      <GoalForm
                        initial={g} busy={disabled} submit="Save" onCancel={() => setEditingGoal(null)}
                        onSubmit={async body => {
                          const failed = await change(() => client.updateGoal(g.id, body), `Saved ${body.title?.trim() ?? g.title}.`);
                          if (!failed) setEditingGoal(null);
                          return failed;
                        }}
                      />
                    )}
                    <TaskList tasks={tasksOf(traction.tasks, { goalId: g.id })} busy={disabled} noun="task" onUpdate={updateTask} onAdd={body => change(() => client.createGoalTask(g.id, body))} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="dash-card" aria-labelledby="ven-rocks-h">
            <div className="ven-head">
              <h2 id="ven-rocks-h" className="dash-card-title">Rocks</h2>
              {!addingRock && <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => setAddingRock(true)}>Add a rock</button>}
            </div>
            {addingRock && (
              <RockForm
                quarter={traction.quarter} goals={openGoals(traction.goals)} busy={disabled} submit="Add rock" onCancel={() => setAddingRock(false)}
                onSubmit={async body => {
                  const failed = await change(() => client.createRock(nodeId, body), `Added ${body.title?.trim() ?? 'the rock'}.`);
                  if (!failed) setAddingRock(false);
                  return failed;
                }}
              />
            )}
            {traction.rocks.length === 0 && <p className="dash-card-quiet">No rocks in this quarter yet.</p>}
            {company.length > 0 && (<><h3 className="ven-sub">For the whole business</h3><ul className="ven-tree">{company.map(renderRock)}</ul></>)}
            {individual.length > 0 && (<><h3 className="ven-sub">{company.length > 0 ? 'Individual' : 'Rocks'}</h3><ul className="ven-tree">{individual.map(renderRock)}</ul></>)}
          </section>

          {traction.below.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-below-h">
              <h2 id="ven-below-h" className="dash-card-title">Rocks of the businesses under this one</h2>
              <ul className="ven-tree">
                {traction.below.map(({ nodeId: id, nodeName, rock }) => (
                  <li key={rock.id} className="ven-node">
                    <div className="ven-task-row">
                      <span className="ven-kind">{nodeName}</span>
                      <strong className="ven-rock-title">{rock.title}</strong>
                      <span className="ven-kind">{PERSON_LABEL[rock.owner]}</span>
                      <span className="bud-hint">{ROCK_STATUS_LABEL[rock.status]}, due {shortDay(rock.dueOn)}</span>
                      <a href={`/projects/${encodeURIComponent(id)}/rocks`} className="bud-hint">Open</a>
                    </div>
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

export default function RocksRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/rocks' });
  return <Rocks nodeId={nodeId} />;
}
