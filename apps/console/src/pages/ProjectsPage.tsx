// Projects, Businesses: the businesses the owner runs, nested under one another, each with its vision. A business has no
// end date, so it is archived, never finished. Names are plain text. Everything is the owner's; no agent reaches it.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { ventureClient, KIND_LABEL, isPersonal, type NodeKind, type VentureLoad, type VentureNode } from './venture-data.js';
import { MONTHS, moveTargets, treeRows } from './venture-utils.js';

export type ProjectsClient = Pick<typeof ventureClient, 'loadNodes' | 'createNode' | 'updateNode' | 'archiveNode' | 'restoreNode'>;

const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const KINDS = Object.keys(KIND_LABEL) as NodeKind[];

interface FormValues { name: string; kind: NodeKind; parentId: string | null; timezone: string; fiscalYearStartMonth: number }

/** Name, kind, where it sits, and its timezone and fiscal year. Used to add a business and to edit one. */
function NodeForm({ initial, parents, submit, busy, onSubmit, onCancel }: {
  initial: FormValues; parents: VentureNode[]; submit: string; busy: boolean;
  onSubmit: (v: FormValues) => Promise<string | null>; onCancel?: () => void;
}) {
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const personal = v.kind === 'personal';
  async function go(e: FormEvent) {
    e.preventDefault();
    setError(await onSubmit(v));
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-name`}>
        <span>Name</span>
        <input id={`${id}-name`} className="bud-input" type="text" required maxLength={120} value={v.name} onChange={e => setV({ ...v, name: e.target.value })} />
      </label>
      <label className="bud-field" htmlFor={`${id}-kind`}>
        <span>Kind</span>
        <select id={`${id}-kind`} className="bud-input" value={v.kind}
          onChange={e => { const kind = e.target.value as NodeKind; setV({ ...v, kind, parentId: kind === 'personal' ? null : v.parentId }); }}>
          {KINDS.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
      </label>
      {personal
        ? <p className="bud-hint ven-form-note">A personal project stands on its own and keeps a scorecard, issues, to-dos and files.</p>
        : (
          <label className="bud-field" htmlFor={`${id}-parent`}>
            <span>Under</span>
            <select id={`${id}-parent`} className="bud-input" value={v.parentId ?? ''} onChange={e => setV({ ...v, parentId: e.target.value || null })}>
              <option value="">Nothing (top level)</option>
              {parents.filter(p => !isPersonal(p)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
      <label className="bud-field" htmlFor={`${id}-zone`}>
        <span>Timezone</span>
        <input id={`${id}-zone`} className="bud-input" type="text" placeholder="America/Toronto (blank: the instance's)" maxLength={64} value={v.timezone} onChange={e => setV({ ...v, timezone: e.target.value })} />
      </label>
      {!personal && (
        <label className="bud-field" htmlFor={`${id}-fy`}>
          <span>Fiscal year starts</span>
          <select id={`${id}-fy`} className="bud-input" value={v.fiscalYearStartMonth} onChange={e => setV({ ...v, fiscalYearStartMonth: Number(e.target.value) })}>
            {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </label>
      )}
      <div className="ven-form-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || v.name.trim() === ''}>{submit}</button>
        {onCancel && <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>}
      </div>
      {error && <p className="bud-error" role="alert">{error}</p>}
    </form>
  );
}

const blank = (): FormValues => ({ name: '', kind: 'business', parentId: null, timezone: '', fiscalYearStartMonth: 1 });
const asValues = (n: VentureNode): FormValues => ({ name: n.name, kind: n.kind, parentId: n.parentId, timezone: n.timezone ?? '', fiscalYearStartMonth: n.fiscalYearStartMonth });

function visionLine(n: VentureNode): string {
  if (n.visionVersion !== null) return `Vision version ${n.visionVersion}${n.hasDraft ? ', draft in progress' : ''}`;
  return n.hasDraft ? 'Vision draft in progress' : 'No vision yet';
}

export function Projects({ client = ventureClient }: { client?: ProjectsClient }) {
  const [load, setLoad] = useState<VentureLoad<VentureNode[]> | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadNodes();
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  const nodes = load?.state === 'ok' ? load.data : [];
  const rows = treeRows(nodes, showArchived);
  const archivedCount = nodes.filter(n => n.archivedAt !== null).length;
  const live = nodes.filter(n => n.archivedAt === null);

  /** Run a change; on failure return the server's words to show beside the form. */
  async function change(work: () => Promise<unknown>, done: string): Promise<string | null> {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      return said(err);
    }
    setBusy(false);
    setMessage({ kind: 'ok', text: done });
    await refresh();
    return null;
  }

  const toBody = (v: FormValues) => ({ name: v.name, kind: v.kind, parentId: v.parentId, timezone: v.timezone.trim() === '' ? null : v.timezone.trim(), fiscalYearStartMonth: v.fiscalYearStartMonth });

  async function archive(n: VentureNode) {
    const error = await change(() => client.archiveNode(n.id), `Archived ${n.name}.`);
    if (error) setMessage({ kind: 'error', text: error });
  }
  async function restore(n: VentureNode) {
    const error = await change(() => client.restoreNode(n.id), `Restored ${n.name}.`);
    if (error) setMessage({ kind: 'error', text: error });
  }

  return (
    <ProjectsShell active="overview">
      <ProjectsGate load={load} />
      {load?.state === 'ok' && (
        <section className="dash-card" aria-labelledby="ven-list-h">
          <div className="ven-head">
            <div>
              <h2 id="ven-list-h" className="dash-card-title">Businesses</h2>
              <p className="bud-hint">Each business keeps its own vision. They nest: a company holds its trade names, and a group holds several.</p>
            </div>
            <div className="ven-actions">
              {archivedCount > 0 && (
                <label className="ven-check">
                  <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} /> Show archived ({archivedCount})
                </label>
              )}
              {!adding && <button type="button" className="btn btn-primary btn-sm" onClick={() => { setAdding(true); setEditingId(null); }}>Add a business</button>}
            </div>
          </div>

          {adding && (
            <NodeForm
              initial={blank()} parents={live} submit="Add business" busy={busy} onCancel={() => setAdding(false)}
              onSubmit={async v => {
                const error = await change(() => client.createNode(toBody(v)), `Added ${v.name.trim()}.`);
                if (!error) setAdding(false);
                return error;
              }}
            />
          )}

          {message && <p className={message.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={message.kind === 'ok' ? 'status' : 'alert'}>{message.text}</p>}

          {rows.length === 0 ? (
            <p className="dash-card-quiet">{nodes.length === 0 ? 'No businesses yet. Add the first one to start its vision.' : 'Every business is archived.'}</p>
          ) : (
            <ul className="ven-tree">
              {rows.map(({ node: n, depth }) => (
                <li key={n.id} className={`ven-node${n.archivedAt ? ' is-archived' : ''}`} style={{ paddingLeft: `${depth * 22}px` }}>
                  <div className="ven-node-row">
                    <div className="ven-node-main">
                      {n.archivedAt
                        ? <span className="ven-node-name">{n.name}</span>
                        : isPersonal(n)
                          ? <Link to="/projects/$nodeId/scorecard" params={{ nodeId: n.id }} className="ven-node-name">{n.name}</Link>
                          : <Link to="/projects/$nodeId/vision" params={{ nodeId: n.id }} className="ven-node-name">{n.name}</Link>}
                      <span className="ven-kind">{KIND_LABEL[n.kind]}</span>
                      {n.archivedAt && <span className="ven-kind">Archived</span>}
                      <span className="bud-hint">{isPersonal(n) ? 'Scorecard, issues, to-dos and files' : visionLine(n)}</span>
                    </div>
                    <div className="ven-actions">
                      {n.archivedAt ? (
                        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Restore ${n.name}`} onClick={() => void restore(n)}>Restore</button>
                      ) : (
                        <>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Edit ${n.name}`} onClick={() => { setEditingId(editingId === n.id ? null : n.id); setAdding(false); }}>Edit</button>
                          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Archive ${n.name}`} onClick={() => void archive(n)}>Archive</button>
                        </>
                      )}
                    </div>
                  </div>
                  {editingId === n.id && !n.archivedAt && (
                    <NodeForm
                      initial={asValues(n)} parents={moveTargets(nodes, n.id)} submit="Save" busy={busy} onCancel={() => setEditingId(null)}
                      onSubmit={async v => {
                        const error = await change(() => client.updateNode(n.id, toBody(v)), `Saved ${v.name.trim()}.`);
                        if (!error) setEditingId(null);
                        return error;
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </ProjectsShell>
  );
}

export default function ProjectsRoute() {
  return <Projects />;
}
