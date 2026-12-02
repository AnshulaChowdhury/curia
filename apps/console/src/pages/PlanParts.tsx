// Pieces the plan pages share: choosing who owns something, and a list of tasks with a way to add, change, finish and put
// them away. Used under rocks and goals (RocksPage) and for the weekly to-dos (TodosPage). Plain text only.
import { useId, useState, type FormEvent } from 'react';
import { PERSON_LABEL, type PlanTask, type Person, type TaskInput } from './traction-data.js';
import { isFinished, shortDay } from './traction-utils.js';

export type Save<T> = (value: T) => Promise<string | null>;

export function PersonSelect({ label, value, onChange, disabled }: { label: string; value: Person; onChange: (p: Person) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <label className="bud-field" htmlFor={id}>
      <span>{label}</span>
      <select id={id} className="bud-input" value={value} disabled={disabled} onChange={e => onChange(e.target.value as Person)}>
        {(Object.keys(PERSON_LABEL) as Person[]).map(p => <option key={p} value={p}>{PERSON_LABEL[p]}</option>)}
      </select>
    </label>
  );
}

/** A task's words, owner and day. Adds a task, or changes one when `initial` is given. */
export function TaskForm({ initial, submit, busy, onSubmit, onCancel, dueHint }: {
  initial?: PlanTask; submit: string; busy: boolean; onSubmit: Save<TaskInput>; onCancel?: () => void; dueHint?: string;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [owner, setOwner] = useState<Person>(initial?.owner ?? 'owner');
  const [dueOn, setDueOn] = useState(initial?.dueOn ?? '');
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  async function go(e: FormEvent) {
    e.preventDefault();
    const body: TaskInput = { title, owner, description, dueOn: dueOn === '' ? null : dueOn };
    // A new task with no day leaves the day to the server (a to-do gets a week); a change with none clears it.
    if (!initial && dueOn === '') delete body.dueOn;
    const failed = await onSubmit(body);
    setError(failed);
    if (!failed && !initial) { setTitle(''); setDescription(''); setDueOn(''); }
  }

  return (
    <form className="ven-form ven-task-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-t`}>
        <span>Task</span>
        <input id={`${id}-t`} className="bud-input" type="text" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <PersonSelect label="Who" value={owner} onChange={setOwner} />
      <label className="bud-field" htmlFor={`${id}-d`}>
        <span>Due</span>
        <input id={`${id}-d`} className="bud-input" type="date" value={dueOn} onChange={e => setDueOn(e.target.value)} />
        {dueHint && <span className="bud-hint">{dueHint}</span>}
      </label>
      <label className="bud-field ven-wide" htmlFor={`${id}-n`}>
        <span>Notes</span>
        <textarea id={`${id}-n`} className="bud-input ven-area" rows={2} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} />
      </label>
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || title.trim() === ''}>{submit}</button>
        {onCancel && <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>}
      </div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

function TaskItem({ task, busy, onUpdate }: { task: PlanTask; busy: boolean; onUpdate: Save<{ taskId: string; patch: TaskInput }> }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = task.status === 'done';
  const away = task.status === 'cancelled';

  async function change(patch: TaskInput) {
    setError(await onUpdate({ taskId: task.taskId, patch }));
  }

  return (
    <li className={`ven-task${isFinished(task) ? ' is-finished' : ''}`}>
      <div className="ven-task-row">
        <label className="ven-check">
          <input
            type="checkbox" checked={done} disabled={busy || away}
            aria-label={done ? `Reopen ${task.title}` : `Mark ${task.title} done`}
            onChange={() => void change({ status: done ? 'open' : 'done' })}
          />
          <span className="ven-task-title">{task.title}</span>
        </label>
        <span className="ven-kind">{PERSON_LABEL[task.owner]}</span>
        {task.dueOn && <span className="bud-hint">Due {shortDay(task.dueOn)}</span>}
        {away && <span className="ven-kind">Put away</span>}
        {!isFinished(task) && (
          <span className="ven-actions">
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Edit ${task.title}`} onClick={() => setEditing(!editing)}>Edit</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Put away ${task.title}`} onClick={() => void change({ status: 'cancelled' })}>Put away</button>
          </span>
        )}
      </div>
      {task.description !== '' && <p className="bud-hint ven-task-notes">{task.description}</p>}
      {error && <p className="bud-error" role="alert">{error}</p>}
      {editing && (
        <TaskForm
          initial={task} submit="Save" busy={busy} onCancel={() => setEditing(false)}
          onSubmit={async body => {
            const failed = await onUpdate({ taskId: task.taskId, patch: body });
            if (!failed) setEditing(false);
            return failed;
          }}
        />
      )}
    </li>
  );
}

/** The tasks under one rock, goal or business, with a form to add another. */
export function TaskList({ tasks, busy, noun, onAdd, onUpdate, dueHint }: {
  tasks: PlanTask[]; busy: boolean; noun: string; onAdd: Save<TaskInput>; onUpdate: Save<{ taskId: string; patch: TaskInput }>; dueHint?: string;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="ven-tasks">
      {tasks.length > 0 && (
        <ul className="ven-task-list">
          {tasks.map(t => <TaskItem key={t.taskId} task={t} busy={busy} onUpdate={onUpdate} />)}
        </ul>
      )}
      {adding ? (
        <TaskForm
          submit={`Add ${noun}`} busy={busy} {...(dueHint ? { dueHint } : {})} onCancel={() => setAdding(false)}
          onSubmit={async body => {
            const failed = await onAdd(body);
            if (!failed) setAdding(false);
            return failed;
          }}
        />
      ) : (
        <button type="button" className="btn btn-secondary btn-sm ven-add" disabled={busy} onClick={() => setAdding(true)}>Add a {noun}</button>
      )}
    </div>
  );
}
