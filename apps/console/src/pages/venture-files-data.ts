// The owner-only /api/ventures/*/files routes: a business's own files (business plans, pro formas), on its Files tab.

import { apiFetch } from '../api.js';
import { VentureFailed, ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type VentureFileKind = 'business_plan' | 'pro_forma' | 'other';
export const FILE_KIND_LABEL: Record<VentureFileKind, string> = { business_plan: 'Business plan', pro_forma: 'Pro forma', other: 'Other' };
export interface VentureFile {
  id: string; nodeId: string; filename: string; format: 'docx' | 'pdf' | 'md' | 'xlsx' | 'csv'; kind: VentureFileKind; size: number;
  pages: number | null; uploadedFrom: 'chat' | 'projects'; proposalId: string | null; archivedAt: string | null; createdAt: string;
}

export const FILE_ACCEPT = '.docx,.pdf,.md,.xlsx,.csv';
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export function createVentureFilesClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;
  const one = (id: string) => `/api/ventures/files/${encodeURIComponent(id)}`;
  return {
    loadFiles: (nodeId: string, archived: boolean) => load<{ files: VentureFile[]; nodes: VentureNode[] }>('the files', async () => {
      const [files, nodes] = await Promise.all([
        call<{ files: VentureFile[] }>(`${node(nodeId)}/files${archived ? '?archived=1' : ''}`),
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
      ]);
      return { files: files.files, nodes: nodes.nodes };
    }),
    async uploadFile(nodeId: string, file: File, kind: VentureFileKind): Promise<VentureFile> {
      const res = await f(`${node(nodeId)}/files?name=${encodeURIComponent(file.name)}&kind=${kind}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer(),
      });
      if (!res.ok) {
        const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
        throw new VentureFailed(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.', res.status);
      }
      return ((await res.json()) as { file: VentureFile }).file;
    },
    async updateFile(fileId: string, patch: { filename?: string; kind?: VentureFileKind }): Promise<VentureFile> {
      return (await call<{ file: VentureFile }>(one(fileId), 'PATCH', patch)).file;
    },
    async archiveFile(fileId: string): Promise<void> { await call(`${one(fileId)}/archive`, 'POST'); },
    async restoreFile(fileId: string): Promise<void> { await call(`${one(fileId)}/restore`, 'POST'); },
    downloadHref: (fileId: string) => `${one(fileId)}/download`,
  };
}

export type VentureFilesClient = ReturnType<typeof createVentureFilesClient>;
export const ventureFilesClient: VentureFilesClient = createVentureFilesClient();
export type { VentureLoad };
