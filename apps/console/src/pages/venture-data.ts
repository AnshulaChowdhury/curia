// Data access for the Projects pages: the owner-only /api/ventures routes in src/channels/http/routes/ventures.ts.
// Pages never fetch directly. A 401 or 403 means "locked": the pages never show partial data.
//
// Everything here is text the owner wrote: React renders it as plain text, never as HTML.
import { apiFetch } from '../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type NodeKind = 'company' | 'group' | 'business' | 'personal';
export const KIND_LABEL: Record<NodeKind, string> = { company: 'Company', group: 'Group', business: 'Business', personal: 'Personal project' };

/** A personal project (ADR-098) keeps only these tabs: no vision, rocks or meetings, and no files. */
export const PERSONAL_TABS = ['scorecard', 'issues', 'todos'] as const;
export const isPersonal = (n: Pick<VentureNode, 'kind'> | null | undefined): boolean => n?.kind === 'personal';

export interface VentureNode {
  id: string; parentId: string | null; name: string; kind: NodeKind; timezone: string | null;
  fiscalYearStartMonth: number; position: number; archivedAt: string | null;
  visionVersion: number | null; hasDraft: boolean;
}

export interface CoreValue { id: string; name: string; description: string }
export interface Horizon { byDate: string; revenue: string; profit: string; measurables: string }
export interface VisionContent {
  coreValues: CoreValue[];
  coreFocus: { purpose: string; niche: string };
  tenYearTarget: { target: string; byDate: string };
  marketing: { targetMarket: string; uniques: string[]; provenProcess: string; guarantee: string };
  threeYear: Horizon & { picture: string[] };
  oneYear: Horizon;
}

export type VisionStatus = 'draft' | 'current' | 'superseded';
export interface VisionVersion { version: number; status: VisionStatus; content: VisionContent; revision: number; adoptedAt: string | null; updatedAt: string }
export interface VisionHistoryEntry { version: number; status: VisionStatus; adoptedAt: string | null }
export interface VisionView { current: VisionVersion | null; draft: VisionVersion | null; history: VisionHistoryEntry[] }

export type VentureLoad<T> =
  | { state: 'ok'; data: T }
  | { state: 'locked' }
  | { state: 'error'; message: string };

export interface NodeInput { name: string; parentId?: string | null; kind?: NodeKind; timezone?: string | null; fiscalYearStartMonth?: number }

/** The server refused, with words the owner can read. `status` 409 on a vision means somebody saved in between. */
export class VentureFailed extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function stateForStatus(status: number): 'ok' | 'locked' | 'error' {
  if (status === 401 || status === 403) return 'locked';
  return status >= 200 && status < 300 ? 'ok' : 'error';
}

/** The one way the Projects pages talk to the server: a call that raises the server's words, and a load that never throws. */
export function ventureCaller(f: Fetcher = apiFetch) {
  async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await f(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new VentureFailed(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.', res.status);
    }
    return (await res.json()) as T;
  }

  async function load<T>(what: string, read: () => Promise<T>): Promise<VentureLoad<T>> {
    try {
      return { state: 'ok', data: await read() };
    } catch (e) {
      if (e instanceof VentureFailed && stateForStatus(e.status) === 'locked') return { state: 'locked' };
      console.error(`projects: could not load ${what}`, e);
      return { state: 'error', message: `Could not load ${what}.` };
    }
  }

  return { call, load };
}

export function createVentureClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);

  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;

  return {
    /** Every business, archived ones too: the page hides them until asked. */
    loadNodes: () => load<VentureNode[]>('the businesses', async () => (await call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1')).nodes),
    /** One business's vision and the list of its businesses, for the heading and the way back. */
    loadVision: (id: string) => load<{ nodes: VentureNode[]; vision: VisionView }>('the vision', async () => {
      const [nodes, vision] = await Promise.all([
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
        call<VisionView>(`${node(id)}/vision`),
      ]);
      return { nodes: nodes.nodes, vision };
    }),
    async createNode(input: NodeInput): Promise<VentureNode> {
      return (await call<{ node: VentureNode }>('/api/ventures/nodes', 'POST', input)).node;
    },
    async updateNode(id: string, patch: Partial<NodeInput> & { position?: number }): Promise<VentureNode> {
      return (await call<{ node: VentureNode }>(node(id), 'PATCH', patch)).node;
    },
    async archiveNode(id: string): Promise<VentureNode> {
      return (await call<{ node: VentureNode }>(`${node(id)}/archive`, 'POST')).node;
    },
    async restoreNode(id: string): Promise<VentureNode> {
      return (await call<{ node: VentureNode }>(`${node(id)}/restore`, 'POST')).node;
    },
    async getVersion(id: string, version: number): Promise<VisionVersion> {
      return (await call<{ version: VisionVersion }>(`${node(id)}/vision/versions/${version}`)).version;
    },
    /** `expectedRevision` is the draft's revision last seen, or null when there was no draft. */
    async saveDraft(id: string, content: VisionContent, expectedRevision: number | null): Promise<VisionVersion> {
      return (await call<{ draft: VisionVersion }>(`${node(id)}/vision/draft`, 'PUT', { content, expectedRevision })).draft;
    },
    async discardDraft(id: string): Promise<void> {
      await call(`${node(id)}/vision/draft`, 'DELETE');
    },
    async adopt(id: string, expectedRevision: number): Promise<VisionVersion> {
      return (await call<{ current: VisionVersion }>(`${node(id)}/vision/adopt`, 'POST', { expectedRevision })).current;
    },
  };
}

export type VentureClient = ReturnType<typeof createVentureClient>;
export const ventureClient: VentureClient = createVentureClient();
