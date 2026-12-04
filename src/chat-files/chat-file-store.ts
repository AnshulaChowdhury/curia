// chat-file-store.ts — files the owner attaches in the web chat: at most four at a time per chat, one of them a
// spreadsheet at most. The bytes are kept, so a file can later be filed to a business; a file never filed is deleted
// 7 days after it was attached (expired rows are cleared whenever the store is used, so no timer is needed).
//
// A PDF's and a Markdown file's text is read here when the file arrives. A Word file's text arrives later from the
// browser's sandboxed converter (setText); a spreadsheet's cells go to the budget sheet store as before (linkSheet).
// Agents never reach this store directly: they read through narrower readers that take the chat from the delegation.

import { createHash } from 'node:crypto';
import type { DbPool } from '../db/connection.js';
import type { Logger } from '../logger.js';
import { isUuid } from '../util/uuid.js';
import { isConversationId } from '../budget/sheet-store.js';
import { ChatFileError, SPREADSHEET_FORMATS, checkFile, type FileFormat } from './file-format.js';
import { cleanText, markdownText, pdfText } from './document-text.js';

export const MAX_ATTACHED = 4;

/** A file as the console and agents see it: never its bytes. */
export interface ChatFileInfo {
  id: string;
  filename: string;
  format: FileFormat;
  size: number;
  /** Whether its contents can be read yet: a document's text has arrived, or a spreadsheet's cells are linked. */
  ready: boolean;
  pages: number | null;
  characters: number | null;
  sheetId: string | null;
  createdAt: string;
  expiresAt: string;
}

interface Row {
  id: string; filename: string; format: FileFormat; size: number; pages: number | null; characters: number | null;
  sheet_id: string | null; created_at: Date; expires_at: Date;
}

const COLUMNS = `id, filename, format, octet_length(bytes)::int AS size, pages, char_length(text)::int AS characters, sheet_id, created_at, expires_at`;

const info = (r: Row): ChatFileInfo => ({
  id: r.id, filename: r.filename, format: r.format, size: r.size, pages: r.pages, characters: r.characters, sheetId: r.sheet_id,
  ready: SPREADSHEET_FORMATS.includes(r.format) ? r.sheet_id !== null : r.characters !== null,
  createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
});

function conversationOf(v: unknown): string {
  if (!isConversationId(v)) throw new ChatFileError('A chat id is required');
  return v;
}

function fileIdOf(v: unknown): string {
  if (!isUuid(v)) throw new ChatFileError('Bad file id');
  return v;
}

export class ChatFileStore {
  constructor(private readonly pool: DbPool, private readonly logger: Pick<Logger, 'info' | 'warn'>) {}

  /** Clears files never filed whose seven days are up. */
  private async purge(): Promise<void> {
    const gone = await this.pool.query(`DELETE FROM chat_files WHERE status <> 'filed' AND expires_at <= now()`);
    if (gone.rowCount) this.logger.info({ removed: gone.rowCount }, 'chat files: expired files removed');
  }

  /**
   * Stores a file attached in this chat. A PDF's and a Markdown file's text is read now; a Word file waits for its text
   * from the browser, a spreadsheet for its sheet. The same bytes attached twice to one chat are stored once.
   */
  async add(conversationId: unknown, rawName: unknown, bytes: Buffer): Promise<{ file: ChatFileInfo; duplicate: boolean }> {
    const chat = conversationOf(conversationId);
    if (typeof rawName !== 'string') throw new ChatFileError('The file needs a name');
    const { name, format } = checkFile(rawName, bytes);
    await this.purge();
    // Read before taking the chat's lock: a long PDF can take a moment.
    const read = format === 'pdf' ? await pdfText(bytes, this.logger) : format === 'md' ? { text: markdownText(bytes), pages: null } : null;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // One add at a time per chat, so the limits below cannot be raced.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`chat_files:${chat}`]);
      const same = await client.query<Row>(`SELECT ${COLUMNS} FROM chat_files WHERE conversation_id = $1 AND status = 'attached' AND sha256 = $2`, [chat, sha256]);
      if (same.rows[0]) {
        await client.query('COMMIT');
        return { file: info(same.rows[0]), duplicate: true };
      }
      const attached = await client.query<{ format: FileFormat }>(`SELECT format FROM chat_files WHERE conversation_id = $1 AND status = 'attached'`, [chat]);
      if (attached.rows.length >= MAX_ATTACHED) throw new ChatFileError(`A chat can hold ${MAX_ATTACHED} files at once. Detach one first.`, 'conflict');
      if (SPREADSHEET_FORMATS.includes(format) && attached.rows.some(r => SPREADSHEET_FORMATS.includes(r.format))) {
        throw new ChatFileError('A chat can hold one spreadsheet at a time. Detach the other one first.', 'conflict');
      }
      const made = await client.query<Row>(
        `INSERT INTO chat_files (conversation_id, filename, format, bytes, sha256, text, pages) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
        [chat, name, format, bytes, sha256, read?.text ?? null, read?.pages ?? null]);
      await client.query('COMMIT');
      return { file: info(made.rows[0]!), duplicate: false };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** A Word file's text, as the browser's sandboxed converter read it. Cleaned here: nothing from the browser is trusted. */
  async setText(fileId: unknown, conversationId: unknown, rawText: unknown, pages?: unknown): Promise<ChatFileInfo> {
    const id = fileIdOf(fileId);
    const chat = conversationOf(conversationId);
    if (typeof rawText !== 'string') throw new ChatFileError('The text must be a string');
    const text = cleanText(rawText);
    const count = pages === undefined || pages === null ? null : Number(pages);
    if (count !== null && (!Number.isInteger(count) || count < 1 || count > 10_000)) throw new ChatFileError('pages must be a whole number');
    const done = await this.pool.query<Row>(
      `UPDATE chat_files SET text = $3, pages = $4 WHERE id = $1 AND conversation_id = $2 AND status = 'attached' AND format = 'docx' RETURNING ${COLUMNS}`,
      [id, chat, text, count]);
    if (!done.rows[0]) throw new ChatFileError('That file is not a Word document waiting in this chat', 'not_found');
    return info(done.rows[0]);
  }

  /** Ties a spreadsheet to the sheet its cells were stored in. The sheet must be the one attached to the same chat. */
  async linkSheet(fileId: unknown, conversationId: unknown, sheetId: unknown): Promise<ChatFileInfo> {
    const id = fileIdOf(fileId);
    const chat = conversationOf(conversationId);
    if (!isUuid(sheetId)) throw new ChatFileError('Bad sheet id');
    const sheet = await this.pool.query('SELECT 1 FROM budget_sheets WHERE id = $1 AND conversation_id = $2', [sheetId, chat]);
    if (!sheet.rowCount) throw new ChatFileError('That sheet is not the one attached to this chat', 'not_found');
    const done = await this.pool.query<Row>(
      `UPDATE chat_files SET sheet_id = $3 WHERE id = $1 AND conversation_id = $2 AND status = 'attached' AND format IN ('xlsx', 'csv') RETURNING ${COLUMNS}`,
      [id, chat, sheetId]);
    if (!done.rows[0]) throw new ChatFileError('That file is not a spreadsheet waiting in this chat', 'not_found');
    return info(done.rows[0]);
  }

  /** The files attached to this chat, oldest first. */
  async list(conversationId: unknown): Promise<ChatFileInfo[]> {
    const chat = conversationOf(conversationId);
    await this.purge();
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM chat_files WHERE conversation_id = $1 AND status = 'attached' ORDER BY created_at, id`, [chat]);
    return rows.map(info);
  }

  /** Takes a file off the chat. Its bytes stay until its seven days are up, in case it was filed meanwhile. */
  async detach(fileId: unknown, conversationId: unknown): Promise<void> {
    const done = await this.pool.query(
      `UPDATE chat_files SET status = 'detached' WHERE id = $1 AND conversation_id = $2 AND status = 'attached'`,
      [fileIdOf(fileId), conversationOf(conversationId)]);
    if (!done.rowCount) throw new ChatFileError('That file is not attached to this chat', 'not_found');
  }
}
