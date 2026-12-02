// The parts of a quarterly or yearly planning meeting that are not in the weekly one: reviewing the quarter's rocks (and, for a
// year, its goals) with a way to carry a rock on, the six-part health check, a look at the vision, and setting the next quarter's
// rocks (and, for a year, the next year's goals). Presentational: the meeting page owns loading and saving. Plain text only.
import { useId, useState, type FormEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { PersonSelect, type Save } from './PlanParts.js';
import { HEALTH, type Health, type HealthComponent, type MeetingKind } from './meeting-data.js';
import { GOAL_STATUS_LABEL, PERSON_LABEL, ROCK_STATUS_LABEL, type GoalInput, type GoalStatus, type Person, type RockInput, type RockStatus, type Traction } from './traction-data.js';
import { fiscalYearOf, progressOf, shortDay, tasksOf } from './traction-utils.js';
import { shiftDay } from './meeting-utils.js';
import type { VisionView } from './venture-data.js';
import { dayLabel } from './venture-utils.js';

const within = (date: string, y: { start: string; end: string }) => date >= y.start && date <= y.end;

/** The years a yearly meeting looks at: the one just ending, and the one that follows it. */
function years(reviewed: Traction): { year: { start: string; end: string }; following: { start: string; end: string } } {
  const f = reviewed.node.fiscalYearStartMonth;
  const year = fiscalYearOf(reviewed.quarter.start, f);
  return { year, following: fiscalYearOf(shiftDay(year.end, 1), f) };
}

export function ReviewPanel({ kind, reviewed, next, busy, onRockStatus, onCarry, onGoalStatus }: {
  kind: MeetingKind; reviewed: Traction; next: Traction; busy: boolean;
  onRockStatus: (rockId: string, status: RockStatus) => void; onCarry: (rockId: string) => void; onGoalStatus: (goalId: string, status: GoalStatus) => void;
}) {
  const carried = new Set(next.rocks.map(r => r.carriedFromId).filter((id): id is string => id !== null));
  const { year } = years(reviewed);
  const goals = reviewed.goals.filter(g => within(g.targetDate, year) && g.status !== 'dropped');
  return (
    <>
      {kind === 'annual' && (
        <>
          <h3 className="ven-sub">Goals for the year ({shortDay(year.start)} to {shortDay(year.end)})</h3>
          {goals.length === 0 ? <p className="dash-card-quiet">No goals were set for this year.</p> : (
            <ul className="ven-tree">
              {goals.map(g => (
                <li key={g.id} className="ven-node">
                  <div className="ven-task-row">
                    <strong className="ven-rock-title">{g.title}</strong>
                    <span className="ven-kind">{PERSON_LABEL[g.owner]}</span>
                    <span className="bud-hint">By {shortDay(g.targetDate)}</span>
                    <span className="ven-actions">
                      <label className="bud-sr" htmlFor={`rg-${g.id}`}>Status of {g.title}</label>
                      <select id={`rg-${g.id}`} className="bud-input ven-status" value={g.status} disabled={busy} onChange={e => onGoalStatus(g.id, e.target.value as GoalStatus)}>
                        {(Object.keys(GOAL_STATUS_LABEL) as GoalStatus[]).map(s => <option key={s} value={s}>{GOAL_STATUS_LABEL[s]}</option>)}
                      </select>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <h3 className="ven-sub">Rocks of the quarter ({shortDay(reviewed.quarter.start)} to {shortDay(reviewed.quarter.end)})</h3>
      {reviewed.rocks.length === 0 ? <p className="dash-card-quiet">No rocks were set for this quarter.</p> : (
        <ul className="ven-tree">
          {reviewed.rocks.map((r) => {
            const { done, total } = progressOf(tasksOf(reviewed.tasks, { rockId: r.id }));
            const gone = carried.has(r.id);
            return (
              <li key={r.id} className={`ven-node${r.status === 'dropped' ? ' is-archived' : ''}`}>
                <div className="ven-task-row">
                  <strong className="ven-rock-title">{r.title}</strong>
                  <span className="ven-kind">{PERSON_LABEL[r.owner]}</span>
                  {total > 0 && <span className="bud-hint">{done} of {total} tasks done</span>}
                  <span className="ven-actions">
                    <label className="bud-sr" htmlFor={`rr-${r.id}`}>Status of {r.title}</label>
                    <select id={`rr-${r.id}`} className="bud-input ven-status" value={r.status} disabled={busy} onChange={e => onRockStatus(r.id, e.target.value as RockStatus)}>
                      {(Object.keys(ROCK_STATUS_LABEL) as RockStatus[]).map(s => <option key={s} value={s}>{ROCK_STATUS_LABEL[s]}</option>)}
                    </select>
                    {gone ? <span className="ven-kind">Carried on</span> : (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy || r.status === 'dropped'} aria-label={`Carry ${r.title} on`} onClick={() => onCarry(r.id)}>Carry on</button>
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export function HealthPanel({ health, busy, onRate }: { health: Health; busy: boolean; onRate: (component: HealthComponent, value: number | null) => void }) {
  return (
    <ul className="ven-tree">
      {HEALTH.map(h => (
        <li key={h.key} className="ven-node">
          <div className="ven-task-row">
            <strong className="ven-rock-title">{h.label}</strong>
            <span className="bud-hint">{h.prompt}</span>
            <span className="ven-actions">
              <label className="bud-sr" htmlFor={`hc-${h.key}`}>Rating for {h.label}</label>
              <select id={`hc-${h.key}`} className="bud-input ven-status" value={health[h.key] ?? ''} disabled={busy} onChange={e => onRate(h.key, e.target.value === '' ? null : Number(e.target.value))}>
                <option value="">Not rated</option>
                {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function VisionPanel({ nodeId, vision }: { nodeId: string; vision: VisionView | null }) {
  const current = vision?.current ?? null;
  return (
    <>
      <p className="bud-hint">
        {current ? `Version ${current.version} was adopted ${dayLabel(current.adoptedAt)}. ` : 'No version has been adopted yet. '}
        {vision?.draft ? 'A draft is in progress.' : 'No draft is in progress.'}
      </p>
      {current && (
        <dl className="ven-notes">
          {current.content.coreFocus.purpose !== '' && <div><dt>Purpose</dt><dd>{current.content.coreFocus.purpose}</dd></div>}
          {current.content.tenYearTarget.target !== '' && <div><dt>10-year target</dt><dd>{current.content.tenYearTarget.target}</dd></div>}
          {current.content.oneYear.measurables !== '' && <div><dt>1-year plan</dt><dd>{current.content.oneYear.measurables}</dd></div>}
        </dl>
      )}
      <p><Link to="/projects/$nodeId/vision" params={{ nodeId }} className="btn btn-secondary btn-sm">Open the vision</Link></p>
    </>
  );
}

function RockForm({ quarterStart, busy, onSubmit }: { quarterStart: string; busy: boolean; onSubmit: Save<RockInput> }) {
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState<Person>('owner');
  const [company, setCompany] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    const failed = await onSubmit({ title, owner, isCompanyRock: company, quarterStart });
    setError(failed);
    if (!failed) { setTitle(''); setCompany(false); }
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-t`}><span>New rock</span>
        <input id={`${id}-t`} className="bud-input" type="text" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <PersonSelect label="Who" value={owner} onChange={setOwner} />
      <label className="ven-check"><input type="checkbox" checked={company} onChange={e => setCompany(e.target.checked)} /> A priority for the whole business</label>
      <div className="ven-form-actions"><button type="submit" className="btn btn-secondary btn-sm" disabled={busy || title.trim() === ''}>Add rock</button></div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

function GoalForm({ defaultDate, busy, onSubmit }: { defaultDate: string; busy: boolean; onSubmit: Save<GoalInput> }) {
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState<Person>('owner');
  const [date, setDate] = useState(defaultDate);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    const failed = await onSubmit({ title, owner, targetDate: date });
    setError(failed);
    if (!failed) setTitle('');
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-t`}><span>New goal</span>
        <input id={`${id}-t`} className="bud-input" type="text" required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <PersonSelect label="Who" value={owner} onChange={setOwner} />
      <label className="bud-field" htmlFor={`${id}-d`}><span>Meet it by</span>
        <input id={`${id}-d`} className="bud-input" type="date" required value={date} onChange={e => setDate(e.target.value)} />
      </label>
      <div className="ven-form-actions"><button type="submit" className="btn btn-secondary btn-sm" disabled={busy || title.trim() === '' || date === ''}>Add goal</button></div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

export function NextPanel({ kind, reviewed, next, busy, onAddRock, onAddGoal }: {
  kind: MeetingKind; reviewed: Traction; next: Traction; busy: boolean; onAddRock: Save<RockInput>; onAddGoal: Save<GoalInput>;
}) {
  const { following } = years(reviewed);
  const goals = next.goals.filter(g => g.status === 'open' && within(g.targetDate, following));
  return (
    <>
      {kind === 'annual' && (
        <>
          <h3 className="ven-sub">Goals for the next year ({shortDay(following.start)} to {shortDay(following.end)})</h3>
          {goals.length === 0 ? <p className="dash-card-quiet">None set yet.</p> : (
            <ul className="ven-history">{goals.map(g => <li key={g.id}><span>{g.title}</span><span className="bud-hint">{PERSON_LABEL[g.owner]}, by {shortDay(g.targetDate)}</span></li>)}</ul>
          )}
          <GoalForm defaultDate={following.end} busy={busy} onSubmit={onAddGoal} />
        </>
      )}
      <h3 className="ven-sub">Rocks for the next quarter ({shortDay(next.quarter.start)} to {shortDay(next.quarter.end)})</h3>
      {next.rocks.length === 0 ? <p className="dash-card-quiet">None set yet.</p> : (
        <ul className="ven-history">
          {next.rocks.map(r => (
            <li key={r.id}>
              <span>{r.title}</span>
              <span className="bud-hint">{PERSON_LABEL[r.owner]}{r.isCompanyRock ? ', for the whole business' : ''}{r.carriedFromId ? ', carried on' : ''}</span>
            </li>
          ))}
        </ul>
      )}
      <RockForm quarterStart={next.quarter.start} busy={busy} onSubmit={onAddRock} />
    </>
  );
}
