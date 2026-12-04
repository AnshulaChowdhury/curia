// The owner-only /api/chat/files routes: files attached to a web chat. The file itself is sent as the request body.

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type ChatFileFormat = 'docx' | 'pdf' | 'md' | 'xlsx' | 'csv';
export interface ChatFile {
  id: string;
  filename: string;
  format: ChatFileFormat;
  size: number;
  /** Its contents can be read: a document's text has arrived, or a spreadsheet's sheet is linked. */
  ready: boolean;
  pages: number | null;
  characters: number | null;
  sheetId: string | null;
  createdAt: string;
  expiresAt: string;
}

export const isSpreadsheetFile = (f: Pick<ChatFile, 'format'>): boolean => f.format === 'xlsx' || f.format === 'csv';

export function createChatFilesClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await f(path, init);
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const one = (id: string) => `/api/chat/files/${encodeURIComponent(id)}`;
  return {
    list: async (conversationId: string) =>
      (await call<{ files: ChatFile[] }>(`/api/chat/files?conversationId=${encodeURIComponent(conversationId)}`)).files,
    upload: async (conversationId: string, file: File) => {
      const query = `conversationId=${encodeURIComponent(conversationId)}&name=${encodeURIComponent(file.name)}`;
      return call<{ file: ChatFile; duplicate: boolean }>(`/api/chat/files?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer(),
      });
    },
    setText: async (id: string, conversationId: string, text: string) =>
      (await call<{ file: ChatFile }>(`${one(id)}/text`, json('PUT', { conversationId, text }))).file,
    linkSheet: async (id: string, conversationId: string, sheetId: string) =>
      (await call<{ file: ChatFile }>(`${one(id)}/sheet`, json('PUT', { conversationId, sheetId }))).file,
    detach: async (id: string, conversationId: string) => {
      await call(`${one(id)}?conversationId=${encodeURIComponent(conversationId)}`, { method: 'DELETE' });
    },
  };
}

export const chatFilesClient = createChatFilesClient();
