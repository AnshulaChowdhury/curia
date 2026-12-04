// The files attached to this chat: a business plan, a pro forma, an appendix. Each file is sent to the server first,
// which checks it and keeps it. A spreadsheet then goes to the grid beside the chat as before; a Word document is read
// in the sandboxed converter frame and its text sent on. A PDF or Markdown file is read by the server itself. When a
// later step fails, the file is taken off the chat again, so nothing half-read is left attached.

import { useCallback, useEffect, useRef, useState } from 'react';
import { attachProblem, readWordFile } from '../../sheets/convert-client.js';
import type { SheetInfo } from '../../sheets/sheet-client.js';
import { chatFilesClient, isSpreadsheetFile, type ChatFile } from './chat-files-client.js';

export interface ChatFiles {
  files: ChatFile[];
  busy: boolean;
  error: string | null;
  add: (files: File[]) => Promise<void>;
  detach: (id: string) => Promise<void>;
  /** Takes the spreadsheet's file off the chat, when its sheet is detached from the bar. */
  detachSpreadsheet: () => Promise<void>;
  dismissError: () => void;
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

export function useChatFiles(
  conversationId: string | null,
  ensureConversationId: () => string,
  sheet: { add: (file: File) => Promise<SheetInfo | null>; detach: () => Promise<void> },
  client: Pick<typeof chatFilesClient, 'list' | 'upload' | 'setText' | 'linkSheet' | 'detach'> = chatFilesClient,
  readWord: (file: File) => Promise<string> = readWordFile,
): ChatFiles {
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped by every change made here, so a lookup that started earlier cannot undo it.
  const changes = useRef(0);

  const refresh = useCallback(async (chat: string) => {
    const before = changes.current;
    try {
      const found = await client.list(chat);
      if (changes.current === before) setFiles(found);
    } catch (err) {
      // Not the owner, or the server is unreachable: there is simply nothing attached to show.
      console.error('[useChatFiles] could not list the attached files:', err);
    }
  }, [client]);

  useEffect(() => { if (conversationId) void refresh(conversationId); }, [conversationId, refresh]);

  /** Takes a stored file off the chat after a later step failed; a failure here is logged, the first one is reported. */
  const undo = useCallback(async (id: string, chat: string) => {
    try {
      await client.detach(id, chat);
    } catch (err) {
      console.error('[useChatFiles] could not take a half-attached file off the chat:', err);
    }
  }, [client]);

  const add = useCallback(async (picked: File[]) => {
    if (picked.length === 0) return;
    setBusy(true); setError(null);
    const problems: string[] = [];
    const chat = ensureConversationId();
    for (const file of picked) {
      const problem = attachProblem(file);
      if (problem) { problems.push(`${file.name}: ${problem}`); continue; }
      let stored: ChatFile | null = null;
      try {
        changes.current += 1;
        stored = (await client.upload(chat, file)).file;
        if (isSpreadsheetFile(stored)) {
          if (!stored.ready) {
            const made = await sheet.add(file);
            if (!made) throw new Error('the spreadsheet could not be read');
            await client.linkSheet(stored.id, chat, made.id);
          }
        } else if (stored.format === 'docx' && !stored.ready) {
          await client.setText(stored.id, chat, await readWord(file));
        }
      } catch (err) {
        console.error('[useChatFiles] attach failed:', err);
        problems.push(`${file.name}: ${reason(err)}`);
        if (stored) await undo(stored.id, chat);
      }
    }
    await refresh(chat);
    setError(problems.length ? problems.join(' ') : null);
    setBusy(false);
  }, [client, ensureConversationId, readWord, refresh, sheet, undo]);

  const detach = useCallback(async (id: string) => {
    if (!conversationId) return;
    const file = files.find(f => f.id === id);
    setError(null);
    try {
      changes.current += 1;
      await client.detach(id, conversationId);
      if (file && isSpreadsheetFile(file)) await sheet.detach();
    } catch (err) {
      console.error('[useChatFiles] detach failed:', err);
      setError(reason(err));
    }
    await refresh(conversationId);
  }, [client, conversationId, files, refresh, sheet]);

  const detachSpreadsheet = useCallback(async () => {
    const file = files.find(isSpreadsheetFile);
    if (!file || !conversationId) return;
    try {
      changes.current += 1;
      await client.detach(file.id, conversationId);
    } catch (err) {
      console.error('[useChatFiles] could not take the spreadsheet file off the chat:', err);
      setError(reason(err));
    }
    await refresh(conversationId);
  }, [client, conversationId, files, refresh]);

  return { files, busy, error, add, detach, detachSpreadsheet, dismissError: () => setError(null) };
}
