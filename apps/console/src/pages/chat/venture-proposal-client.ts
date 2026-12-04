// The owner-only /api/ventures/proposals routes: changes to a business's plan the assistant proposed in this chat,
// waiting for a yes.

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type ChangeKind = 'goal' | 'rock' | 'task' | 'todo' | 'issue' | 'measurable';
export interface ChangeView { kind: ChangeKind; title: string; detail: string }
export interface VentureProposal {
  id: string; nodeId: string; business: string; summary: string; changes: ChangeView[]; expiresAt: string;
}

export function createVentureProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
    apply: (id: string, conversationId: string) => call<{ applied: number; business: string }>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const ventureProposalClient = createVentureProposalClient();
