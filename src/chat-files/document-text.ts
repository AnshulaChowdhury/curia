// document-text.ts — the text of an attached document, as an agent will read it. Whatever produced it (the browser's
// sandboxed converter for a Word file, pdf-parse for a PDF, the bytes themselves for Markdown), it is cleaned the same
// way before it is stored: line breaks kept, other control characters turned into spaces, anything shaped like a
// password, key or token removed (ADR-070). Too long is refused, never cut, so an agent never reads half a plan as if it
// were the whole.

import { createRequire } from 'node:module';
import type { Logger } from '../logger.js';
import { redactSecrets } from '../security/redact-secrets.js';
import { ChatFileError } from './file-format.js';

// pdf-parse ships CommonJS only; load it the way the file-parse skill does.
const require = createRequire(import.meta.url);
const { PDFParse } = require('pdf-parse') as typeof import('pdf-parse');

/** About sixty pages of a business plan. */
export const MAX_TEXT_CHARACTERS = 200_000;
/** Less than this from a PDF means it has no text layer worth reading. */
export const MIN_PDF_CHARACTERS = 200;

/** Text ready to store, or a ChatFileError saying why it cannot be. */
export function cleanText(raw: string): string {
  const text = redactSecrets(
    raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim(),
  );
  if (text === '') throw new ChatFileError('No text could be read from that file');
  if ([...text].length > MAX_TEXT_CHARACTERS) {
    throw new ChatFileError('That document is longer than Curia can read in one go (about 60 pages). Attach the parts that matter.', 'too_large');
  }
  return text;
}

/** The marker put before each page of a PDF, so whatever reads it can say which page a figure came from. */
export const pageMarker = (page: number): string => `[Page ${page}]`;

/** The text of a PDF, page by page, with a marker before each page. Refuses a PDF with no text layer. */
export async function pdfText(bytes: Buffer, logger: Pick<Logger, 'warn'>): Promise<{ text: string; pages: number }> {
  const parser = new PDFParse({ data: new Uint8Array(bytes) });
  let pages: { num: number; text: string }[];
  try {
    const parsed = await parser.getText({ pageJoiner: '' });
    pages = parsed.pages ?? [];
  } catch (err) {
    throw new ChatFileError(`That PDF could not be read${err instanceof Error && err.message ? ` (${err.message.slice(0, 120)})` : ''}`);
  } finally {
    // Releasing the parser must never hide the real outcome; a failure here is only worth a warning.
    await parser.destroy().catch((err: unknown) => { logger.warn({ err }, 'chat files: releasing the PDF parser failed'); });
  }
  const joined = pages.map(p => `${pageMarker(p.num)}\n${p.text.trim()}`).join('\n\n');
  const body = pages.map(p => p.text).join('').replace(/\s+/g, '');
  if (body.length < MIN_PDF_CHARACTERS) {
    throw new ChatFileError('That PDF looks scanned: it has no text layer to read. Export it from the original document, or attach the .docx.');
  }
  return { text: cleanText(joined), pages: pages.length };
}

/** The text of a Markdown file. Its bytes were already checked as UTF-8 (file-format.ts). */
export const markdownText = (bytes: Buffer): string => cleanText(bytes.toString('utf8'));
