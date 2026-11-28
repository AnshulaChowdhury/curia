// The owner-only /api/budget/rule-proposals routes: rule changes the assistant proposed in this chat, waiting for a yes.

import { apiFetch } from '../../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface RuleChange {
  action: 'add' | 'change' | 'remove';
  match: { payee?: string; contains?: string; direction?: 'in' | 'out' };
  category: string | null;
  was: string | null;
  /** Transactions this change would re-categorise or uncategorise. */
  affects: number;
}
export interface RuleProposal { id: string; changes: RuleChange[]; expiresAt: string }
export interface RulesApplied { rules: number; changed: number }

export function createRuleProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/budget/rule-proposals/${encodeURIComponent(id)}`;
  return {
    pending: async (conversationId: string) =>
      (await call<{ proposal: RuleProposal | null }>(`/api/budget/rule-proposals?conversationId=${encodeURIComponent(conversationId)}`)).proposal ?? null,
    apply: (id: string, conversationId: string) => call<RulesApplied>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const ruleProposalClient = createRuleProposalClient();
