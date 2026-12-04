// @vitest-environment happy-dom
// Attaching files in the chat as the owner does: several at once, each sent to the server first, a spreadsheet on to the
// grid, a Word document read in the sandbox, and anything half-done taken off the chat again.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useChatFiles, type ChatFiles } from './useChatFiles.js';
import type { ChatFile } from './chat-files-client.js';
import type { SheetInfo } from '../../sheets/sheet-client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stored = (over: Partial<ChatFile>): ChatFile => ({
  id: 'f1', filename: 'plan.pdf', format: 'pdf', size: 2048, ready: true, pages: 12, characters: 5000, sheetId: null,
  createdAt: '2026-12-04T10:00:00Z', expiresAt: '2026-12-11T10:00:00Z', ...over,
});
const sheetInfo: SheetInfo = { id: 's1', name: 'pro-forma', version: 1, updatedAt: '', expiresAt: '' };

let attached: ChatFile[] = [];
const client = {
  list: vi.fn(async () => attached),
  upload: vi.fn(async (_chat: string, file: File) => {
    const ext = file.name.split('.').pop() as ChatFile['format'];
    const made = stored({ id: `id-${file.name}`, filename: file.name, format: ext, ready: ext === 'pdf' || ext === 'md' });
    attached = [...attached, made];
    return { file: made, duplicate: false };
  }),
  setText: vi.fn(async (id: string) => {
    attached = attached.map(f => (f.id === id ? { ...f, ready: true } : f));
    return attached.find(f => f.id === id)!;
  }),
  linkSheet: vi.fn(async (id: string, _chat: string, sheetId: string) => {
    attached = attached.map(f => (f.id === id ? { ...f, ready: true, sheetId } : f));
    return attached.find(f => f.id === id)!;
  }),
  detach: vi.fn(async (id: string) => { attached = attached.filter(f => f.id !== id); }),
};
const sheet = { add: vi.fn(async (): Promise<SheetInfo | null> => sheetInfo), detach: vi.fn(async () => {}) };
const readWord = vi.fn(async () => '# Plan\nVision text');

let root: Root | null = null;
let hook: ChatFiles;
function Probe() {
  hook = useChatFiles('chat-1', () => 'chat-1', sheet, client, readWord);
  return null;
}
const file = (name: string, size = 100) => new File(['x'.repeat(size)], name);

beforeEach(async () => {
  vi.clearAllMocks();
  attached = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  root = createRoot(document.createElement('div'));
  await act(async () => { root!.render(<Probe />); });
});
afterEach(() => { act(() => root?.unmount()); root = null; vi.restoreAllMocks(); });

describe('useChatFiles', () => {
  it('attaches a plan and a pro forma together: the PDF read by the server, the workbook sent on to the grid', async () => {
    await act(async () => { await hook.add([file('plan.pdf'), file('pro-forma.xlsx')]); });
    expect(client.upload).toHaveBeenCalledTimes(2);
    expect(sheet.add).toHaveBeenCalledTimes(1);
    expect(client.linkSheet).toHaveBeenCalledWith('id-pro-forma.xlsx', 'chat-1', 's1');
    expect(hook.files.map(f => [f.filename, f.ready])).toEqual([['plan.pdf', true], ['pro-forma.xlsx', true]]);
    expect(hook.error).toBeNull();
  });

  it('reads a Word document in the sandbox and sends its text on', async () => {
    await act(async () => { await hook.add([file('plan.docx')]); });
    expect(readWord).toHaveBeenCalledTimes(1);
    expect(client.setText).toHaveBeenCalledWith('id-plan.docx', 'chat-1', '# Plan\nVision text');
    expect(hook.files[0]!.ready).toBe(true);
  });

  it('refuses a file of the wrong kind before sending it, and still attaches the rest', async () => {
    await act(async () => { await hook.add([file('old.doc'), file('plan.md')]); });
    expect(client.upload).toHaveBeenCalledTimes(1);
    expect(hook.error).toMatch(/old\.doc: .*Old \.doc/);
    expect(hook.files.map(f => f.filename)).toEqual(['plan.md']);
  });

  it('takes a Word document off the chat when the sandbox cannot read it', async () => {
    readWord.mockRejectedValueOnce(new Error('That file could not be read. bad zip'));
    await act(async () => { await hook.add([file('plan.docx')]); });
    expect(client.detach).toHaveBeenCalledWith('id-plan.docx', 'chat-1');
    expect(hook.files).toEqual([]);
    expect(hook.error).toMatch(/plan\.docx: That file could not be read/);
  });

  it('takes a spreadsheet off the chat when the grid cannot hold it', async () => {
    sheet.add.mockResolvedValueOnce(null);
    await act(async () => { await hook.add([file('pro-forma.xlsx')]); });
    expect(client.detach).toHaveBeenCalledWith('id-pro-forma.xlsx', 'chat-1');
    expect(hook.files).toEqual([]);
  });

  it('reports what the server refused, in its words', async () => {
    client.upload.mockRejectedValueOnce(new Error('A chat can hold 4 files at once. Detach one first.'));
    await act(async () => { await hook.add([file('appendix.pdf')]); });
    expect(hook.error).toBe('appendix.pdf: A chat can hold 4 files at once. Detach one first.');
  });

  it('detaches a document, and a spreadsheet together with its sheet', async () => {
    await act(async () => { await hook.add([file('plan.pdf'), file('pro-forma.xlsx')]); });
    await act(async () => { await hook.detach('id-plan.pdf'); });
    expect(sheet.detach).not.toHaveBeenCalled();
    await act(async () => { await hook.detach('id-pro-forma.xlsx'); });
    expect(sheet.detach).toHaveBeenCalledTimes(1);
    expect(hook.files).toEqual([]);
  });
});
