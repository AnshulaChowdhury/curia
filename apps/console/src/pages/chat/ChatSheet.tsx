// The chat's file controls: the attach button, the bars above the message box (documents, and the spreadsheet), and the
// grid beside the chat.

import type { SheetInfo } from '../../sheets/sheet-client.js';
import { ATTACH_ACCEPT } from '../../sheets/convert-client.js';
import { CHAT_PATH } from './useChatSheet.js';
import { isSpreadsheetFile, type ChatFile } from './chat-files-client.js';

const PAPERCLIP = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </svg>
);

/**
 * Chooses files: a business plan, a pro forma, a spreadsheet. On a page that was not loaded as the chat page it cannot
 * open the file converter, so it is a full page load of the chat instead.
 */
export function AttachButton({ ready, busy, onFiles }: { ready: boolean; busy: boolean; onFiles: (files: File[]) => void }) {
  if (!ready) {
    return (
      <a className="btn btn-secondary chat-attach" href={`${CHAT_PATH}?attach=1`} aria-label="Attach files" title="Attach files (reloads the chat once)">
        {PAPERCLIP}
      </a>
    );
  }
  return (
    <label className="btn btn-secondary chat-attach" title="Attach files (.docx, .pdf, .md, .xlsx or .csv)">
      <input className="bud-sr" type="file" accept={ATTACH_ACCEPT} multiple disabled={busy} aria-label="Attach files"
        onChange={e => { const picked = Array.from(e.target.files ?? []); e.target.value = ''; if (picked.length) onFiles(picked); }} />
      {busy ? <span aria-hidden="true">…</span> : PAPERCLIP}
    </label>
  );
}

const size = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** The documents attached to the chat (the spreadsheet has its own bar), each with its own Detach. */
export function FilesBar({ files, busy, error, onDetach, onDismiss }: {
  files: ChatFile[]; busy: boolean; error: string | null; onDetach: (id: string) => void; onDismiss: () => void;
}) {
  const documents = files.filter(f => !isSpreadsheetFile(f));
  if (documents.length === 0 && !busy && !error) return null;
  return (
    <div className="chat-sheet-bar chat-files-bar">
      {busy && <span role="status">Attaching…</span>}
      {documents.length > 0 && (
        <ul className="chat-files" aria-label="Attached documents">
          {documents.map(f => (
            <li key={f.id}>
              <span className="chat-sheet-name"><strong>{f.filename}</strong> · {f.pages ? `${f.pages} page${f.pages === 1 ? '' : 's'} · ` : ''}{size(f.size)}{f.ready ? '' : ' · reading…'}</span>
              <button type="button" className="bud-link" aria-label={`Detach ${f.filename}`} onClick={() => onDetach(f.id)}>Detach</button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <span className="bud-error" role="alert">
          {error} <button type="button" className="bud-link" onClick={onDismiss}>Dismiss</button>
        </span>
      )}
    </div>
  );
}

export function SheetBar({ sheet, ready, open, busy, error, hint, onToggle, onDetach }: {
  sheet: SheetInfo | null; ready: boolean; open: boolean; busy: boolean; error: string | null; hint: boolean;
  onToggle: () => void; onDetach: () => void;
}) {
  if (!sheet && !busy && !error && !hint) return null;
  return (
    <div className="chat-sheet-bar">
      {busy && <span role="status">Reading the spreadsheet…</span>}
      {!busy && !sheet && !error && hint && <span>Choose the paperclip to pick your files.</span>}
      {sheet && (
        <>
          <span className="chat-sheet-name">Attached: <strong>{sheet.name}</strong></span>
          {ready
            ? <button type="button" className="bud-link" aria-expanded={open} onClick={onToggle}>{open ? 'Hide sheet' : 'Show sheet'}</button>
            : <a className="bud-link" href={CHAT_PATH}>Show sheet</a>}
          <button type="button" className="bud-link" onClick={onDetach}>Detach</button>
        </>
      )}
      {error && <span className="bud-error" role="alert">{error}</span>}
    </div>
  );
}

/** The grid, in its own page with its own policy. Hiding keeps it loaded, so nothing being typed is dropped. */
export function SheetSide({ sheet, hidden }: { sheet: SheetInfo; hidden: boolean }) {
  return (
    <aside className="chat-sheet" hidden={hidden} aria-label={`Spreadsheet ${sheet.name}`}>
      <iframe key={sheet.id} title={`Spreadsheet ${sheet.name}`} src={`/budget/sheet-frame?id=${encodeURIComponent(sheet.id)}`} />
    </aside>
  );
}
