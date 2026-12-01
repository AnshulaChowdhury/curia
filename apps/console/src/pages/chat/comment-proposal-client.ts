// The owner-only /api/budget/comment-proposals routes: budget comments the assistant proposed in this chat, waiting for a yes.

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface ProposedComment {
  categoryId: string | null; category: string | null; month: string | null; text: string;
  /** The category as proposed, kept while the owner has the comment on another one. */
  proposed?: { categoryId: string | null; category: string };
}
export interface CommentProposal {
  id: string; changes: ProposedComment[]; expiresAt: string;
  /** Categories still waiting in the budget proposal: the comments cannot be added until it is applied. */
  waitingFor?: string[];
}
/** The proposal waiting, if any, and the categories its comments can be put on. */
export interface WaitingComments { proposal: CommentProposal | null; categories: Array<{ id: string; name: string }> }

export function createCommentProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/budget/comment-proposals/${encodeURIComponent(id)}`;
  return {
    pending: (conversationId: string) => call<WaitingComments>(`/api/budget/comment-proposals?conversationId=${encodeURIComponent(conversationId)}`),
    setCategory: (id: string, conversationId: string, index: number, categoryId: string | null) =>
      call<WaitingComments>(one(id), { conversationId, index, categoryId }, 'PATCH'),
    apply: (id: string, conversationId: string) => call<{ added: number }>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const commentProposalClient = createCommentProposalClient();
