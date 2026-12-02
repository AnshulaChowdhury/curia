// One business's vision: write a draft, save it as often as you like, and adopt it. The adopted version is kept as
// history when the next one is adopted. The server decides what is stored; this page keeps the form and says what
// happened. If somebody saved in between, the save is refused and the page says so rather than overwrite.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { VisionForm } from './VisionForm.js';
import { ventureClient, VentureFailed, type VentureLoad, type VentureNode, type VisionVersion, type VisionView } from './venture-data.js';
import { issuesClient, type Issue } from './issues-data.js';
import { copyVision, dayLabel, emptyVision, pathNames, sameVision } from './venture-utils.js';
import type { VisionContent } from './venture-data.js';

export type VisionClient = Pick<typeof ventureClient, 'loadVision' | 'getVersion' | 'saveDraft' | 'discardDraft' | 'adopt'>;

interface Loaded { nodes: VentureNode[]; vision: VisionView }
type Note = { kind: 'ok' | 'error'; text: string; stale?: boolean };

const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

export function Vision({ nodeId, client = ventureClient, issues = issuesClient }: { nodeId: string; client?: VisionClient; issues?: Pick<typeof issuesClient, 'loadIssues'> }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [form, setForm] = useState<VisionContent>(emptyVision());
  const [saved, setSaved] = useState<VisionContent>(emptyVision());
  const [revision, setRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [viewing, setViewing] = useState<VisionVersion | null>(null);
  // The long-term issues are shown on the vision, as read-only: they are worked on the Issues tab. Quiet if they cannot be read.
  const [longTerm, setLongTerm] = useState<Issue[]>([]);
  const asked = useRef(0);

  /** Read everything again and put the form on what the server holds, dropping any unsaved edits. */
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadVision(nodeId);
    if (asked.current !== mine) return;
    setLoad(result);
    if (result.state === 'ok') {
      const base = result.data.vision.draft ?? result.data.vision.current;
      const content = base ? copyVision(base.content) : emptyVision();
      setForm(content);
      setSaved(copyVision(content));
      setRevision(result.data.vision.draft?.revision ?? null);
    }
  }, [client, nodeId]);
  useEffect(() => { setViewing(null); setNote(null); void refresh(); }, [refresh]);
  useEffect(() => {
    let current = true;
    void issues.loadIssues(nodeId).then(r => { if (current) setLongTerm(r.state === 'ok' ? r.data.issues.filter(i => i.status === 'open' && i.horizon === 'long_term') : []); });
    return () => { current = false; };
  }, [issues, nodeId]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const archived = node?.archivedAt != null;
  const dirty = !sameVision(form, saved);
  const hasDraft = data?.vision.draft != null;
  const disabled = busy || archived;

  /** Save the form as the draft; the server's cleaned copy (with the ids it gave new core values) replaces the form. */
  async function saveDraft(): Promise<VisionVersion> {
    const draft = await client.saveDraft(nodeId, form, revision);
    const content = copyVision(draft.content);
    setForm(content);
    setSaved(copyVision(content));
    setRevision(draft.revision);
    return draft;
  }

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ kind: 'ok', text: await work() });
    } catch (err) {
      // 409 means somebody saved in between: the edits on screen are the only copy, so say so and offer the reload.
      setNote({ kind: 'error', text: said(err), stale: err instanceof VentureFailed && err.status === 409 });
    } finally {
      setBusy(false);
    }
  }

  const onSave = () => run(async () => {
    const draft = await saveDraft();
    await refreshNodesOnly();
    return `Draft saved (version ${draft.version}).`;
  });

  const onAdopt = () => run(async () => {
    const rev = dirty || revision === null ? (await saveDraft()).revision : revision;
    const adopted = await client.adopt(nodeId, rev);
    await refresh();
    return `Version ${adopted.version} adopted.`;
  });

  const onDiscard = () => run(async () => {
    await client.discardDraft(nodeId);
    setConfirmDiscard(false);
    await refresh();
    return 'Draft discarded.';
  });

  const onView = (version: number) => run(async () => {
    setViewing(await client.getVersion(nodeId, version));
    return '';
  });

  /** After a save, the tree's "draft in progress" mark changes; the form must not be touched. */
  async function refreshNodesOnly() {
    const result = await client.loadVision(nodeId);
    if (result.state === 'ok') setLoad(result);
  }

  const names = data ? pathNames(data.nodes, nodeId) : [];
  const title = names.length > 0 ? names.join(' / ') : 'Vision';

  return (
    <ProjectsShell active="vision" nodeId={nodeId}>
      <ProjectsGate load={load?.state === 'ok' && !node ? { state: 'error', message: 'No such business.' } : load} />
      {data && node && (
        <>
          <section className="dash-card" aria-labelledby="ven-vision-h">
            <div className="ven-head">
              <div>
                <h2 id="ven-vision-h" className="dash-card-title">{title}</h2>
                <p className="bud-hint">
                  {data.vision.current ? `Version ${data.vision.current.version} adopted ${dayLabel(data.vision.current.adoptedAt)}. ` : 'No version adopted yet. '}
                  {hasDraft ? 'A draft is in progress.' : 'Edit any field to start a draft.'}
                </p>
              </div>
              <div className="ven-actions">
                {dirty && <span className="ven-dirty" role="status">Unsaved changes</span>}
                <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || !dirty} onClick={() => void onSave()}>Save draft</button>
                <button type="button" className="btn btn-primary btn-sm" disabled={disabled || (!dirty && !hasDraft)} onClick={() => void onAdopt()}>
                  {dirty ? 'Save and adopt' : 'Adopt draft'}
                </button>
                {hasDraft && !confirmDiscard && (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => setConfirmDiscard(true)}>Discard draft</button>
                )}
              </div>
            </div>
            {confirmDiscard && (
              <div className="ven-confirm" role="alertdialog" aria-label="Discard the draft?">
                <span>Discard the draft? The adopted version stays as it is.</span>
                <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void onDiscard()}>Discard</button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirmDiscard(false)}>Keep it</button>
              </div>
            )}
            {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to change its vision.</p>}
            {note && note.text !== '' && (
              <p className={note.kind === 'ok' ? 'bud-ok' : 'bud-error'} role={note.kind === 'ok' ? 'status' : 'alert'}>
                {note.text}
                {note.stale && <> <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setNote(null); void refresh(); }}>Reload (drops your edits)</button></>}
              </p>
            )}
          </section>

          <VisionForm value={form} onChange={setForm} disabled={disabled} />

          <section className="dash-card" aria-labelledby="ven-longterm-h">
            <div className="ven-head">
              <h2 id="ven-longterm-h" className="dash-card-title">Long-term issues</h2>
              <Link to="/projects/$nodeId/issues" params={{ nodeId }} className="bud-hint">Work on the issues list</Link>
            </div>
            {longTerm.length === 0 ? <p className="dash-card-quiet">None open. Issues for later are kept on the Issues tab.</p> : (
              <ol className="ven-history">{longTerm.map(i => <li key={i.id}>{i.title}</li>)}</ol>
            )}
          </section>

          {data.vision.history.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-history-h">
              <h2 id="ven-history-h" className="dash-card-title">Versions</h2>
              <ul className="ven-history">
                {data.vision.history.map(h => (
                  <li key={h.version}>
                    <span>Version {h.version}</span>
                    <span className="bud-hint">{h.status === 'draft' ? 'Draft' : h.status === 'current' ? `Current, adopted ${dayLabel(h.adoptedAt)}` : `Adopted ${dayLabel(h.adoptedAt)}`}</span>
                    {h.status !== 'draft' && (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void onView(h.version)}>View version {h.version}</button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {viewing && (
            <section className="ven-view" aria-label={`Version ${viewing.version}`}>
              <div className="dash-card">
                <div className="ven-head">
                  <h2 className="dash-card-title">Version {viewing.version}{viewing.adoptedAt ? `, adopted ${dayLabel(viewing.adoptedAt)}` : ''}</h2>
                  <div className="ven-actions">
                    <button
                      type="button" className="btn btn-secondary btn-sm" disabled={disabled}
                      onClick={() => { setForm(copyVision(viewing.content)); setViewing(null); setNote({ kind: 'ok', text: `Version ${viewing.version} copied into the form. Save it to make it your draft.` }); }}
                    >Use as draft</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setViewing(null)}>Close</button>
                  </div>
                </div>
              </div>
              <VisionForm value={viewing.content} onChange={() => undefined} disabled />
            </section>
          )}
        </>
      )}
    </ProjectsShell>
  );
}

export default function VisionRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/vision' });
  return <Vision nodeId={nodeId} />;
}
