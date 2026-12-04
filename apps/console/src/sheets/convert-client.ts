// Converts a spreadsheet, or reads a Word document's text, by asking the sandboxed converter frame. One frame per file,
// removed afterwards.

import { CONVERTER_PATH, type FromConverter, type ToConverter } from './protocol.js';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** A document (business plan, pro forma as PDF) may be larger than a spreadsheet the grid has to hold. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const CONVERT_TIMEOUT_MS = 30_000;

export const SPREADSHEET = /\.(xlsx|csv)$/i;
export const DOCUMENT = /\.(docx|pdf|md|markdown)$/i;
/** Every kind of file the chat can take, for the file picker. */
export const ATTACH_ACCEPT = '.xlsx,.csv,.docx,.pdf,.md';

/** Why a file cannot be attached to the chat, or null. Old .doc and .xls files, and anything else, are refused. */
export function attachProblem(file: { name: string; size: number }): string | null {
  if (SPREADSHEET.test(file.name)) return fileProblem(file);
  if (!DOCUMENT.test(file.name)) return 'Attach a .docx, .pdf, .md, .xlsx or .csv file. Old .doc and .xls files are not accepted.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > MAX_DOCUMENT_BYTES) return 'That file is larger than 10 MB.';
  return null;
}

/** Why a file cannot be accepted, or null. */
export function fileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(xlsx|csv)$/i.test(file.name)) return 'Choose an .xlsx or .csv file. Old .xls and macro files are not accepted.';
  if (file.size === 0) return 'That file is empty.';
  if (file.size > MAX_FILE_BYTES) return 'That file is larger than 2 MB.';
  return null;
}

export async function convertFile(file: File, doc: Document = document, timeoutMs = CONVERT_TIMEOUT_MS): Promise<unknown> {
  const problem = fileProblem(file);
  if (problem) throw new Error(problem);
  const answer = await inFrame(file, doc, timeoutMs);
  if (answer.kind !== 'done') throw new Error('That file could not be read.');
  return answer.workbook;
}

/** A Word document's text, read in the sandboxed frame. The server cleans it again before storing it. */
export async function readWordFile(file: File, doc: Document = document, timeoutMs = CONVERT_TIMEOUT_MS): Promise<string> {
  if (!/\.docx$/i.test(file.name)) throw new Error('Only a .docx file is read this way.');
  const answer = await inFrame(file, doc, timeoutMs);
  if (answer.kind !== 'document') throw new Error('That file could not be read.');
  return answer.text;
}

type Answer = Extract<FromConverter, { kind: 'done' } | { kind: 'document' }>;

function inFrame(file: File, doc: Document, timeoutMs: number): Promise<Answer> {
  return file.arrayBuffer().then(bytes => talk(file.name, bytes, doc, timeoutMs));
}

function talk(name: string, bytes: ArrayBuffer, doc: Document, timeoutMs: number): Promise<Answer> {
  const frame = doc.createElement('iframe');
  // Without allow-same-origin the frame cannot read cookies, storage or this page.
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.className = 'sheet-converter';
  frame.src = CONVERTER_PATH;
  const view = doc.defaultView!;
  return new Promise((resolve, reject) => {
    let port: MessagePort | null = null;
    const end = (settle: () => void) => {
      view.clearTimeout(timer);
      view.removeEventListener('message', onMessage);
      port?.close();
      frame.remove();
      settle();
    };
    // The frame announces itself with one end of a private channel. The file and the result travel only over that, so
    // neither can reach any other window.
    const onMessage = (event: MessageEvent) => {
      // Our own frame only, once, and only if it has no origin, which is what the sandbox guarantees.
      if (port || event.source !== frame.contentWindow || event.origin !== 'null') return;
      const [handed] = event.ports;
      if ((event.data as FromConverter)?.kind !== 'ready' || !handed) return;
      port = handed;
      port.onmessage = reply => {
        const message = reply.data as FromConverter;
        if (message?.kind === 'done' || message?.kind === 'document') end(() => resolve(message));
        else if (message?.kind === 'failed') end(() => reject(new Error(`That file could not be read. ${message.message}`)));
      };
      const request: ToConverter = { kind: 'convert', name, bytes };
      port.postMessage(request, [bytes]);
    };
    const timer = view.setTimeout(() => end(() => reject(new Error('Reading that file took too long.'))), timeoutMs);
    view.addEventListener('message', onMessage);
    doc.body.appendChild(frame);
  });
}
