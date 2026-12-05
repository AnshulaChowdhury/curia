// The owner-only /api/ventures/proposals routes: changes to a business's plan the Project Manager proposed in this chat,
// waiting for a yes. The owner can untick, edit and settle items on the card first; nothing reaches the plan until Apply.

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type ChangeKind = 'goal' | 'rock' | 'task' | 'todo' | 'issue' | 'measurable' | 'vision' | 'pro_forma';
export type FileKind = 'business_plan' | 'pro_forma' | 'other';
export interface ChoiceOption { value: string | number; source: string }
export interface ChangeView {
  /** Its place on the card, which names it in a revision. */
  key: string;
  kind: ChangeKind;
  title: string;
  detail: string;
  /** Where its figures came from in the files. */
  source?: string;
  /** How a weekly figure was worked out from a monthly or yearly one. */
  derived?: string;
  /** Fields the files disagree on, each still to be chosen. */
  choices?: Array<{ field: string; options: ChoiceOption[] }>;
  /** What the owner chose where the files disagreed. */
  settled?: Array<{ field: string } & ChoiceOption>;
  /** Unticked: kept on the card, not made. */
  excluded?: true;
  /** The fields the owner can change here, as they stand. */
  editable?: Record<string, string | number>;
  /** For a pro forma: the model built from these assumptions against the uploaded pro forma's totals, checked by the server. */
  calibration?: {
    tolerancePct: number; matched: number; off: number;
    results: Array<{ metric: string; year: number; valueCents: number; modelCents: number; diffPct: number | null; matches: boolean; source: string }>;
  };
}
export interface SourceFile { fileId: string; kind: FileKind; filename: string }
export interface VentureProposal {
  id: string; nodeId: string; business: string; summary: string; changes: ChangeView[]; expiresAt: string;
  sourceFiles?: SourceFile[];
  /** How many choices are still open; Apply is refused until there are none. */
  openChoices?: number;
}
/** What the owner changes on the card. Keys are ChangeView keys. */
export interface Revision {
  exclude?: string[];
  include?: string[];
  edits?: Record<string, Record<string, string | number | null>>;
  settle?: Record<string, Record<string, { option: number } | { value: string | number }>>;
  fileKinds?: Record<string, FileKind>;
}

export function createVentureProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/ventures/proposals/${encodeURIComponent(id)}`;
  return {
    pending: async (conversationId: string) =>
      (await call<{ proposal: VentureProposal | null }>(`/api/ventures/proposals?conversationId=${encodeURIComponent(conversationId)}`)).proposal,
    apply: (id: string, conversationId: string) => call<{ applied: number; business: string; filed?: number }>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
    revise: (id: string, conversationId: string, revision: Revision) =>
      call<{ proposal: VentureProposal; alsoUnticked: string[] }>(one(id), { conversationId, ...revision }, 'PATCH'),
    saveFiles: (id: string, conversationId: string) =>
      call<{ filed: number; alreadyThere: number; business: string }>(`${one(id)}/save-files`, { conversationId }),
  };
}

export const ventureProposalClient = createVentureProposalClient();
