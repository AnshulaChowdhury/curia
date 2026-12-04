// One business's files: its business plans, pro formas and the like (ADR-097). They arrive kept from a chat, when the
// owner applies what the Project Manager proposed from them or keeps them on their own, or uploaded here. A file is
// archived, never deleted. Downloads are always downloads: the server never lets the browser open them in place.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { FILE_ACCEPT, FILE_KIND_LABEL, MAX_FILE_BYTES, ventureFilesClient, type VentureFile, type VentureFileKind, type VentureFilesClient, type VentureLoad } from './venture-files-data.js';
import type { VentureNode } from './venture-data.js';
import { dayLabel, pathNames } from './venture-utils.js';

export type ProjectFilesClient = Pick<VentureFilesClient, 'loadFiles' | 'uploadFile' | 'updateFile' | 'archiveFile' | 'restoreFile' | 'downloadHref'>;

interface Loaded { files: VentureFile[]; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');
const size = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const KINDS = Object.keys(FILE_KIND_LABEL) as VentureFileKind[];

function UploadForm({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (file: File, kind: VentureFileKind) => Promise<string | null>; onCancel: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<VentureFileKind>('business_plan');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  async function go(e: FormEvent) {
    e.preventDefault();
    if (!file) { setError('Choose a file.'); return; }
    if (!/\.(docx|pdf|md|xlsx|csv)$/i.test(file.name)) { setError('Choose a .docx, .pdf, .md, .xlsx or .csv file.'); return; }
    if (file.size > MAX_FILE_BYTES) { setError('That file is larger than 10 MB.'); return; }
    setError(await onSubmit(file, kind));
  }
  return (
    <form className="ven-form" onSubmit={e => void go(e)}>
      <label className="bud-field" htmlFor={`${id}-f`}><span>File</span>
        <input id={`${id}-f`} className="bud-input" type="file" accept={FILE_ACCEPT} onChange={e => setFile(e.target.files?.[0] ?? null)} />
      </label>
      <label className="bud-field" htmlFor={`${id}-k`}><span>What it is</span>
        <select id={`${id}-k`} className="bud-input" value={kind} onChange={e => setKind(e.target.value as VentureFileKind)}>
          {KINDS.map(k => <option key={k} value={k}>{FILE_KIND_LABEL[k]}</option>)}
        </select>
      </label>
      {error && <p className="bud-error" role="alert">{error}</p>}
      <div className="bud-row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Uploading…' : 'Upload'}</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function Rename({ file, busy, onSave, onCancel }: { file: VentureFile; busy: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(file.filename);
  return (
    <form className="ven-inline" onSubmit={e => { e.preventDefault(); onSave(name.trim()); }}>
      <input className="bud-input" aria-label={`New name for ${file.filename}`} value={name} maxLength={255} onChange={e => setName(e.target.value)} />
      <button type="submit" className="btn btn-primary btn-sm" disabled={busy || name.trim() === '' || name.trim() === file.filename}>Save</button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>Cancel</button>
    </form>
  );
}

export function ProjectFiles({ nodeId, client = ventureFilesClient }: { nodeId: string; client?: ProjectFilesClient }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [archived, setArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadFiles(nodeId, archived);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId, archived]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const node = data?.nodes.find(n => n.id === nodeId) ?? null;
  const live = data?.files.filter(f => f.archivedAt === null) ?? [];
  const put = data?.files.filter(f => f.archivedAt !== null) ?? [];

  /** Run a change, then read everything again. Returns the server's words on a refusal, for the form that asked. */
  async function change(work: () => Promise<unknown>, done?: string): Promise<string | null> {
    setBusy(true);
    setNote(null);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      setNote({ kind: 'error', text: said(err) });
      return said(err);
    }
    await refresh();
    setBusy(false);
    if (done) setNote({ kind: 'ok', text: done });
    return null;
  }

  function row(f: VentureFile) {
    const from = f.uploadedFrom === 'chat' ? `From chat, ${dayLabel(f.createdAt)}` : `Uploaded ${dayLabel(f.createdAt)}`;
    return (
      <li key={f.id} className="ven-node">
        <div className="ven-node-row">
          <div className="ven-node-main">
            {renaming === f.id
              ? <Rename file={f} busy={busy} onCancel={() => setRenaming(null)} onSave={name => void change(() => client.updateFile(f.id, { filename: name }), 'Renamed.').then(e => { if (!e) setRenaming(null); })} />
              : <span className="ven-node-name">{f.filename}</span>}
            <span className="bud-hint">{FILE_KIND_LABEL[f.kind]} · {f.format.toUpperCase()} · {size(f.size)}{f.pages ? ` · ${f.pages} pages` : ''} · {from}</span>
          </div>
          <div className="ven-actions">
            <a className="btn btn-secondary btn-sm" href={client.downloadHref(f.id)} download={f.filename}>Download</a>
            {f.archivedAt === null && (
              <>
                <select className="bud-input ven-file-kind" aria-label={`What ${f.filename} is`} value={f.kind} disabled={busy}
                  onChange={e => void change(() => client.updateFile(f.id, { kind: e.target.value as VentureFileKind }))}>
                  {KINDS.map(k => <option key={k} value={k}>{FILE_KIND_LABEL[k]}</option>)}
                </select>
                {renaming !== f.id && <button type="button" className="bud-link" disabled={busy} onClick={() => setRenaming(f.id)}>Rename</button>}
                <button type="button" className="bud-link" disabled={busy} onClick={() => void change(() => client.archiveFile(f.id), `${f.filename} archived.`)}>Archive</button>
              </>
            )}
            {f.archivedAt !== null && (
              <button type="button" className="bud-link" disabled={busy} onClick={() => void change(() => client.restoreFile(f.id), `${f.filename} restored.`)}>Restore</button>
            )}
          </div>
        </div>
      </li>
    );
  }

  return (
    <ProjectsShell active="files" nodeId={nodeId}>
      <ProjectsGate load={load} />
      {data && (
        <>
          <section className="dash-card" aria-labelledby="ven-files-h">
            <div className="ven-head">
              <div>
                <h2 id="ven-files-h" className="dash-card-title">Files{node ? ` · ${pathNames(data.nodes, nodeId).join(' › ')}` : ''}</h2>
                <p className="bud-hint">Business plans, pro formas and the like. Archived, never deleted.</p>
              </div>
              <div className="ven-actions">
                <label className="ven-check"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} /> Show archived</label>
                {!uploading && node?.archivedAt == null && <button type="button" className="btn btn-primary btn-sm" onClick={() => setUploading(true)}>Upload</button>}
              </div>
            </div>
            {uploading && (
              <UploadForm busy={busy} onCancel={() => setUploading(false)}
                onSubmit={async (file, kind) => {
                  const refused = await change(() => client.uploadFile(nodeId, file, kind), `${file.name} uploaded.`);
                  if (!refused) setUploading(false);
                  return refused;
                }} />
            )}
            {note && <p className={note.kind === 'error' ? 'bud-error' : 'bud-hint'} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}
            {live.length === 0
              ? <p className="dash-card-quiet">No files yet. Attach a business plan or pro forma in chat, and the Project Manager will set this business up from it.</p>
              : <ul className="ven-tree">{live.map(row)}</ul>}
          </section>
          {archived && put.length > 0 && (
            <section className="dash-card" aria-labelledby="ven-files-archived-h">
              <h2 id="ven-files-archived-h" className="dash-card-title">Archived</h2>
              <ul className="ven-tree">{put.map(row)}</ul>
            </section>
          )}
        </>
      )}
    </ProjectsShell>
  );
}

export default function ProjectFilesRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/files' });
  return <ProjectFiles nodeId={nodeId} />;
}
