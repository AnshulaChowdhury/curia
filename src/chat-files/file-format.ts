// file-format.ts — what a file attached in the web chat is, decided from its bytes as well as its name, before it is
// stored. Nothing here parses a file: a Word or Excel file is only checked as a zip (its table of contents is read, no
// entry is inflated), a PDF only for its signature, and text only for being UTF-8. The parsers run elsewhere: a Word
// file in the browser's sandboxed converter frame, a PDF through pdf-parse (pdf-text.ts), a spreadsheet as before.

export const FORMATS = ['docx', 'pdf', 'md', 'xlsx', 'csv'] as const;
export type FileFormat = (typeof FORMATS)[number];
export const SPREADSHEET_FORMATS: readonly FileFormat[] = ['xlsx', 'csv'];

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** What a Word or Excel file may unpack to in all, and how far one entry may expand: beyond either it is refused. */
export const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
export const MAX_RATIO = 100;
export const MAX_ZIP_ENTRIES = 5000;

export type ChatFileErrorKind = 'invalid' | 'conflict' | 'not_found' | 'too_large';
export class ChatFileError extends Error {
  constructor(message: string, readonly kind: ChatFileErrorKind = 'invalid') {
    super(message);
    this.name = 'ChatFileError';
  }
}

const EXTENSIONS: Record<string, FileFormat> = { docx: 'docx', pdf: 'pdf', md: 'md', markdown: 'md', xlsx: 'xlsx', csv: 'csv' };

/** The format a file name claims, or null for any other kind of file. */
export function formatOf(name: string): FileFormat | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(name);
  return match ? EXTENSIONS[match[1]!.toLowerCase()] ?? null : null;
}

/** The file name as stored: no folders, no control characters, trimmed, at most 255 characters with its extension kept. */
export function cleanName(raw: string): string {
  const leaf = raw.split(/[\\/]/).pop() ?? '';
  const name = leaf.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (name === '' || name === '.' || name === '..') throw new ChatFileError('The file needs a name');
  if ([...name].length <= 255) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  return [...name.slice(0, name.length - ext.length)].slice(0, 255 - ext.length).join('') + ext;
}

interface ZipEntry { name: string; compressed: number; unpacked: number }

/** The entries a zip's central directory lists. Refuses anything that is not a plain, unencrypted, non-ZIP64 zip. */
export function zipEntries(bytes: Buffer): ZipEntry[] {
  // The end-of-central-directory record sits in the last 22 bytes plus up to 64 KiB of comment.
  if (bytes.length < 22) throw new ChatFileError('That file is damaged or is not what its name says');
  const floor = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= floor; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ChatFileError('That file is damaged or is not what its name says');
  const count = bytes.readUInt16LE(eocd + 10);
  const size = bytes.readUInt32LE(eocd + 12);
  const offset = bytes.readUInt32LE(eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new ChatFileError('That file is too large to read');
  if (count > MAX_ZIP_ENTRIES) throw new ChatFileError('That file has too many parts to read');
  if (offset + size > eocd) throw new ChatFileError('That file is damaged or is not what its name says');
  const entries: ZipEntry[] = [];
  let at = offset;
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw new ChatFileError('That file is damaged or is not what its name says');
    const flags = bytes.readUInt16LE(at + 8);
    if (flags & 0x1) throw new ChatFileError('That file is password-protected. Save a copy without a password and attach that.');
    const compressed = bytes.readUInt32LE(at + 20);
    const unpacked = bytes.readUInt32LE(at + 24);
    if (compressed === 0xffffffff || unpacked === 0xffffffff) throw new ChatFileError('That file is too large to read');
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30);
    const comment = bytes.readUInt16LE(at + 32);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    entries.push({ name, compressed, unpacked });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

/** Throws unless a Word or Excel file is a zip with its main part, and could not unpack into something enormous. */
function checkOfficeZip(bytes: Buffer, format: 'docx' | 'xlsx'): void {
  const entries = zipEntries(bytes);
  const main = format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
  if (!entries.some(e => e.name === main)) {
    throw new ChatFileError(format === 'docx' ? 'That file is not a Word document (.docx)' : 'That file is not an Excel workbook (.xlsx)');
  }
  let total = 0;
  for (const e of entries) {
    total += e.unpacked;
    // A tiny entry may compress well; only a big one that expands a long way is suspect.
    if (e.unpacked > 1024 * 1024 && e.unpacked > Math.max(1, e.compressed) * MAX_RATIO) throw new ChatFileError('That file unpacks to far more than its size, so it is not read');
  }
  if (total > MAX_UNPACKED_BYTES) throw new ChatFileError('That file unpacks to far more than its size, so it is not read');
}

/** Throws unless text bytes are UTF-8 with no NUL. */
function checkText(bytes: Buffer): void {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // The decoder's own message says nothing a person can act on; the reason is fixed and known.
    throw new ChatFileError('That file is not plain UTF-8 text. Save it as UTF-8 and attach it again.');
  }
  if (bytes.includes(0)) throw new ChatFileError('That file is not plain text');
}

/** The checked name and format of a file the owner attached, or a ChatFileError saying why it cannot be taken. */
export function checkFile(rawName: string, bytes: Buffer): { name: string; format: FileFormat } {
  const name = cleanName(rawName);
  const format = formatOf(name);
  if (!format) throw new ChatFileError('Attach a .docx, .pdf, .md, .xlsx or .csv file. Old .doc and .xls files are not accepted.');
  if (bytes.length === 0) throw new ChatFileError('That file is empty');
  if (bytes.length > MAX_FILE_BYTES) throw new ChatFileError('That file is larger than 10 MB', 'too_large');
  switch (format) {
    case 'pdf':
      if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ChatFileError('That file is not a PDF');
      break;
    case 'docx':
    case 'xlsx':
      if (bytes.length < 30 || bytes.readUInt32LE(0) !== 0x04034b50) throw new ChatFileError(format === 'docx' ? 'That file is not a Word document (.docx)' : 'That file is not an Excel workbook (.xlsx)');
      checkOfficeZip(bytes, format);
      break;
    case 'md':
    case 'csv':
      checkText(bytes);
      break;
  }
  return { name, format };
}
