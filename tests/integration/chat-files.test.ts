// Files attached in the web chat, against real Postgres: at most four per chat and one spreadsheet, the same file kept
// once, a Word document's text and a spreadsheet's sheet tied on later, and files never filed gone after seven days.
// Skips without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import pino from 'pino';
import type { Logger } from '../../src/logger.js';
import { ChatFileStore } from '../../src/chat-files/chat-file-store.js';
import { ChatFileError } from '../../src/chat-files/file-format.js';
import { SheetStore } from '../../src/budget/sheet-store.js';
import { requireCuriaTestDatabase } from './require-test-db.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const describeIf = DATABASE_URL ? describe : describe.skip;
const logger: Logger = pino({ level: 'silent' });
const CHAT = 'chat-files-test-0001';
const OTHER = 'chat-files-test-0002';

/** The smallest zip that passes as a Word document or an Excel workbook: one stored entry, its main part. */
function office(main: string, salt = ''): Buffer {
  const name = Buffer.from(main);
  const data = Buffer.from(`<x>${salt}</x>`);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}
const md = (s: string) => Buffer.from(`# Plan\n${s}`);
const BOOK = { sheetOrder: ['s1'], sheets: { s1: { name: 'P&L', cellData: { '0': { '0': { v: 1 } } } } } };

describeIf('chat files', () => {
  let pool: pg.Pool;
  let files: ChatFileStore;
  let sheets: SheetStore;

  const wipe = async () => {
    await pool.query(`DELETE FROM chat_files WHERE conversation_id LIKE 'chat-files-test-%'`);
    await pool.query(`DELETE FROM budget_sheets WHERE conversation_id LIKE 'chat-files-test-%' OR name LIKE 'chat-files-test%'`);
  };
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await requireCuriaTestDatabase(pool);
    files = new ChatFileStore(pool, logger);
    sheets = new SheetStore(pool);
  });
  beforeEach(wipe);
  afterAll(async () => { await wipe(); await pool.end(); });

  it('reads a Markdown file when it arrives, and keeps the same file once per chat', async () => {
    const first = await files.add(CHAT, 'plan.md', md('Vision: coffee for everyone'));
    expect(first.duplicate).toBe(false);
    expect(first.file).toMatchObject({ filename: 'plan.md', format: 'md', ready: true, pages: null });
    const again = await files.add(CHAT, 'plan copy.md', md('Vision: coffee for everyone'));
    expect(again).toMatchObject({ duplicate: true, file: { id: first.file.id } });
    expect((await files.list(CHAT)).map(f => f.filename)).toEqual(['plan.md']);
    expect(await files.list(OTHER)).toEqual([]);
  });

  it('holds four files at most, and one spreadsheet', async () => {
    await files.add(CHAT, 'model.xlsx', office('xl/workbook.xml'));
    await expect(files.add(CHAT, 'kpis.csv', Buffer.from('a,b\n1,2\n'))).rejects.toMatchObject({ kind: 'conflict', message: expect.stringMatching(/one spreadsheet/) });
    await files.add(CHAT, 'a.md', md('a'));
    await files.add(CHAT, 'b.md', md('b'));
    await files.add(CHAT, 'c.docx', office('word/document.xml'));
    await expect(files.add(CHAT, 'd.md', md('d'))).rejects.toMatchObject({ kind: 'conflict', message: expect.stringMatching(/4 files/) });
    const listed = await files.list(CHAT);
    await files.detach(listed.find(f => f.filename === 'a.md')!.id, CHAT);
    await expect(files.add(CHAT, 'd.md', md('d'))).resolves.toMatchObject({ duplicate: false });
  });

  it('takes a Word document\'s text later, cleaned, and only for a Word document in the same chat', async () => {
    const { file } = await files.add(CHAT, 'plan.docx', office('word/document.xml'));
    expect(file.ready).toBe(false);
    await expect(files.setText(file.id, OTHER, 'text')).rejects.toMatchObject({ kind: 'not_found' });
    const read = await files.setText(file.id, CHAT, '# Plan\u0007\r\nRocks', 3);
    expect(read).toMatchObject({ ready: true, pages: 3, characters: '# Plan\nRocks'.length });
    const { file: notes } = await files.add(CHAT, 'notes.md', md('x'));
    await expect(files.setText(notes.id, CHAT, 'other')).rejects.toBeInstanceOf(ChatFileError);
  });

  it('ties a spreadsheet to the sheet attached to the same chat, and to no other', async () => {
    const { file } = await files.add(CHAT, 'pro-forma.xlsx', office('xl/workbook.xml'));
    const elsewhere = await sheets.create({ name: 'chat-files-test other', workbook: BOOK, conversationId: OTHER });
    await expect(files.linkSheet(file.id, CHAT, elsewhere.id)).rejects.toMatchObject({ kind: 'not_found' });
    const here = await sheets.create({ name: 'chat-files-test here', workbook: BOOK, conversationId: CHAT });
    await expect(files.linkSheet(file.id, CHAT, here.id)).resolves.toMatchObject({ ready: true, sheetId: here.id });
  });

  it('forgets files never filed once their seven days are up', async () => {
    const { file } = await files.add(CHAT, 'plan.md', md('old'));
    await pool.query(`UPDATE chat_files SET expires_at = now() - interval '1 minute' WHERE id = $1`, [file.id]);
    expect(await files.list(CHAT)).toEqual([]);
    const { rows } = await pool.query('SELECT 1 FROM chat_files WHERE id = $1', [file.id]);
    expect(rows).toEqual([]);
  });

  it('refuses what is not what its name says, before storing anything', async () => {
    await expect(files.add(CHAT, 'plan.pdf', Buffer.from('<html>'))).rejects.toThrow(/not a PDF/);
    await expect(files.add('bad chat id!', 'plan.md', md('x'))).rejects.toThrow(/chat id/);
    expect(await files.list(CHAT)).toEqual([]);
  });
});
