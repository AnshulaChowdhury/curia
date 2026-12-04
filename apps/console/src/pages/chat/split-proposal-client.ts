// The owner-only /api/budget/split-proposals routes: splits of transactions the assistant proposed in this chat, waiting
// for a yes (ADR-095).

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface ProposedPart { categoryId: string; category: string; amountCents: number; note: string }
/** One transaction, as it was when proposed, and the parts it would be split into. */
export interface ProposedSplit { transactionId: string; date: string; account: string; payee: string; amountCents: number; parts: ProposedPart[] }
export interface SplitProposal { id: string; changes: ProposedSplit[]; expiresAt: string }

export function createSplitProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/budget/split-proposals/${encodeURIComponent(id)}`;
  return {
    pending: async (conversationId: string) =>
      (await call<{ proposal: SplitProposal | null }>(`/api/budget/split-proposals?conversationId=${encodeURIComponent(conversationId)}`)).proposal ?? null,
    apply: (id: string, conversationId: string) => call<{ split: number }>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const splitProposalClient = createSplitProposalClient();
