// Data access for company expenses and their reports: the owner-only routes in
// src/channels/http/routes/expense-reports.ts. Pages never fetch directly.
//
// Payee and bank text comes from bank files: React renders it as plain text, never as HTML.
import { apiFetch } from '../api.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export interface Ref { id: string; name: string }
export type Frequency = 'weekly' | 'biweekly' | 'monthly' | 'quarterly';
export const FREQUENCY_LABEL: Record<Frequency, string> = { weekly: 'Weekly', biweekly: 'Every two weeks', monthly: 'Monthly', quarterly: 'Quarterly' };

export interface QboLists {
  connected: boolean;
  message: string | null;
  locations: Ref[]; classes: Ref[]; expenseAccounts: Ref[]; taxCodes: Ref[]; vendors: Ref[];
}

export interface CategorySetting { categoryId: string; location: Ref | null; qboClass: Ref | null; expenseAccount: Ref | null; taxCode: Ref | null }
export interface CategoryChoices { locationId?: string | null; classId?: string | null; accountId?: string | null; taxCodeId?: string | null }

export type ReportState = 'draft' | 'submitted' | 'part_paid' | 'paid';
export const STATE_LABEL: Record<ReportState, string> = { draft: 'Draft', submitted: 'Submitted', part_paid: 'Part paid', paid: 'Paid' };

export interface ReportSummary {
  id: string; number: number; periodStart: string; periodEnd: string; location: Ref; label: Ref | null; vendor: Ref | null; billDate: string;
  state: ReportState; totalCents: number; paidCents: number; outstandingCents: number; lineCount: number; changedCount: number;
}

export interface ReportLine {
  id: string; transactionId: string; date: string; account: string; payee: string; description: string; amountCents: number; categoryName: string;
  expenseAccount: Ref | null; taxCode: Ref | null; qboClass: Ref | null;
  own: { expenseAccount: boolean; taxCode: boolean; qboClass: boolean };
  memo: string; receiptKept: boolean; moved: boolean; changes: string[];
}

export interface ReportPayment {
  id: string; amountCents: number; paidOn: string; note: string;
  bank: { batchId: string; rowId: string; account: string; description: string; amountCents: number; bookedNote: string | null } | null;
}

export interface ReportDetail extends ReportSummary { ownVendor: boolean; ownBillDate: boolean; lines: ReportLine[]; payments: ReportPayment[] }

export interface ExpenseOverview {
  settings: { frequency: Frequency; startDate: string };
  reports: ReportSummary[];
  labels: Array<{ id: string; name: string; vendor: Ref | null }>;
  attention: {
    noLocation: Array<{ categoryId: string; name: string; transactions: number }>;
    unlabelled: Array<{ account: string; transactions: number }>;
  };
  leftOff: Array<{ transactionId: string; date: string; account: string; payee: string; amountCents: number }>;
}

export interface BankRow {
  batchId: string; rowId: string; account: string; date: string; description: string; amountCents: number; remainingCents: number;
  waitingForAgent: boolean; notes: string[];
}

export interface LineChanges { accountId?: string | null; taxCodeId?: string | null; classId?: string | null; memo?: string; receiptKept?: boolean }
export interface Warning { kind: string; message: string }
export type PaymentInput =
  | { batchId: string; rowId: string; amountCents: number; confirm?: string[] }
  | { amountCents: number; paidOn: string; note: string; confirm?: string[] };

/** A refusal from the server, with what it asks to have confirmed when there is anything. */
export class ExpenseFailed extends Error {
  constructor(message: string, readonly status: number, readonly warnings: Warning[] = []) { super(message); }
}

export function createExpenseClient(f: Fetcher = apiFetch) {
  async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const res = await f(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const reply = (await res.json().catch(() => null)) as { error?: unknown; warnings?: Warning[] } | null;
      throw new ExpenseFailed(typeof reply?.error === 'string' ? reply.error : 'Something went wrong.', res.status, reply?.warnings ?? []);
    }
    return (await res.json()) as T;
  }
  const reportPath = (id: string) => `/api/books/expense-reports/${encodeURIComponent(id)}`;
  const linePath = (id: string, lineId: string) => `${reportPath(id)}/lines/${encodeURIComponent(lineId)}`;
  const categoryPath = (id: string) => `/api/budget/company-categories/${encodeURIComponent(id)}`;
  const one = async (path: string, method: string, body?: unknown) => (await call<{ report: ReportDetail }>(path, method, body)).report;

  return {
    categories: async () => (await call<{ categories: CategorySetting[] }>('/api/budget/company-categories')).categories,
    saveCategory: async (id: string, choices: CategoryChoices): Promise<void> => { await call(categoryPath(id), 'PUT', choices); },
    removeCategory: async (id: string): Promise<void> => { await call(categoryPath(id), 'DELETE'); },
    lists: () => call<QboLists>('/api/books/quickbooks-lists'),
    /** Brings the drafts up to date with the budget, then returns the page. */
    overview: () => call<ExpenseOverview>('/api/books/expense-reports/refresh', 'POST'),
    saveSettings: async (settings: ExpenseOverview['settings']): Promise<void> => { await call('/api/books/expense-settings', 'PUT', settings); },
    setLabelVendor: async (labelId: string, vendorId: string | null): Promise<void> => {
      await call(`/api/books/expense-vendors/${encodeURIComponent(labelId)}`, 'PUT', { vendorId });
    },
    report: (id: string) => one(reportPath(id), 'GET'),
    updateReport: (id: string, changes: { vendorId?: string | null; billDate?: string | null }) => one(reportPath(id), 'PATCH', changes),
    submit: (id: string, lineIds: string[]) => one(`${reportPath(id)}/submit`, 'POST', { lineIds }),
    reopen: async (id: string): Promise<void> => { await call(`${reportPath(id)}/reopen`, 'POST'); },
    updateLine: (id: string, lineId: string, changes: LineChanges) => one(linePath(id, lineId), 'PATCH', changes),
    moveLine: async (id: string, lineId: string, to: 'next' | 'back'): Promise<void> => { await call(`${linePath(id, lineId)}/move`, 'POST', { to }); },
    leaveOff: async (id: string, lineId: string): Promise<void> => { await call(`${linePath(id, lineId)}/leave-off`, 'POST'); },
    restore: async (transactionId: string): Promise<void> => { await call(`/api/books/expense-exclusions/${encodeURIComponent(transactionId)}`, 'DELETE'); },
    bankRows: async () => (await call<{ rows: BankRow[] }>('/api/books/expense-bank-rows')).rows,
    pay: (id: string, payment: PaymentInput) => one(`${reportPath(id)}/payments`, 'POST', payment),
    removePayment: (id: string, paymentId: string) => one(`${reportPath(id)}/payments/${encodeURIComponent(paymentId)}`, 'DELETE'),
  };
}

export type ExpenseClient = ReturnType<typeof createExpenseClient>;
export const expenseClient = createExpenseClient();
