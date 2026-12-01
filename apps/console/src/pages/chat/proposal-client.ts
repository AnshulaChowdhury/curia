// The owner-only /api/budget/proposals routes: changes the assistant proposed in this chat, waiting for a yes.

import { apiFetch } from '../../api.js';
import type { CategoryKind } from '../budget-utils.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface ProposedRow {
  action: 'create' | 'update' | 'archive';
  name: string;
  renameFrom?: string;
  kind: CategoryKind;
  previousKind?: CategoryKind;
  amounts: Array<{ month: string; cents: number | null; was: number | null }>;
  categoryId?: string | null;
  /** The row as the assistant proposed it, while its amounts are on another category. */
  proposed?: { action: 'create' | 'update' | 'archive'; name: string; categoryId?: string | null };
}
export interface CategoryChoice { id: string; name: string }
export interface Proposal { id: string; rows: ProposedRow[]; expiresAt: string }
export interface ProjectedMonth { month: string; incomeCents: number; expenseCents: number; changeCents: number; netWorthCents: number | null; empty: boolean }
/** What is left of the current month: budgeted money the account balances do not reflect yet. */
export interface CurrentMonth {
  month: string; incomeCents: number; expenseCents: number; changeCents: number; netWorthCents: number | null;
  transactions: number; uncategorised: number;
}
/** Where net worth heads if the waiting proposal is approved, worked out by the server. */
export interface Projection { today: { netWorthCents: number; assetsCents: number; debtsCents: number } | null; leftOut: number; thisMonth?: CurrentMonth; months: ProjectedMonth[] }
export interface Waiting {
  proposal: Proposal | null; projection: Projection | null;
  /** The categories a row's amounts can be put on. */
  categories?: CategoryChoice[];
}
export interface Applied { created: number; updated: number; archived: number }

export function createProposalClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
    const res = await f(path, body === undefined ? undefined : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.');
    }
    return (await res.json()) as T;
  }
  const one = (id: string) => `/api/budget/proposals/${encodeURIComponent(id)}`;
  return {
    pending: (conversationId: string) => call<Waiting>(`/api/budget/proposals?conversationId=${encodeURIComponent(conversationId)}`),
    /** One edited amount; null clears it. Returns the proposal as now stored, with its figures. */
    setAmount: (id: string, conversationId: string, name: string, month: string, cents: number | null) =>
      call<Waiting>(one(id), { conversationId, name, month, cents }, 'PATCH'),
    setType: (id: string, conversationId: string, name: string, type: CategoryKind) =>
      call<Waiting>(one(id), { conversationId, name, type }, 'PATCH'),
    /** Puts a row's amounts on another category; null puts them back on the one proposed. */
    setCategory: (id: string, conversationId: string, name: string, categoryId: string | null) =>
      call<Waiting>(one(id), { conversationId, name, categoryId }, 'PATCH'),
    apply: (id: string, conversationId: string) => call<Applied>(`${one(id)}/apply`, { conversationId }),
    discard: async (id: string, conversationId: string) => { await call(`${one(id)}/discard`, { conversationId }); },
  };
}

export const proposalClient = createProposalClient();
