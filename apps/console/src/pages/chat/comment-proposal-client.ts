// The owner-only /api/budget/comment-proposals routes: budget comments the assistant proposed in this chat, waiting for a yes.

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface ProposedComment { categoryId: string | null; category: string | null; month: string | null; text: string }
export interface CommentProposal { id: string; changes: ProposedComment[]; expiresAt: string }

export function createCommentProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/budget/comment-proposals/${encodeURIComponent(id)}`;
  return {
    pending: async (conversationId: string) =>
      (await call<{ proposal: CommentProposal | null }>(`/api/budget/comment-proposals?conversationId=${encodeURIComponent(conversationId)}`)).proposal ?? null,
    apply: (id: string, conversationId: string) => call<{ added: number }>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const commentProposalClient = createCommentProposalClient();
