// qbo-payloads.ts — exactly what an expense report sends to QuickBooks, and how what QuickBooks holds is checked
// against it. Pure: no database, no network.
//
// A report becomes a Bill (accounts payable) owed to its payee. Bank amounts include sales tax, so a bill is sent as
// tax-inclusive with the full amount on each line, the shape the books service uses for purchases. QuickBooks' own
// total is checked afterwards: if it read the amounts any other way, the totals differ and the bill is flagged.

import { createHash } from 'node:crypto';
import type { ReportDetail } from './expense-store.js';

export interface QboRef { value: string }
export interface BillPayload {
  VendorRef: QboRef;
  DepartmentRef: QboRef;
  TxnDate: string;
  DueDate: string;
  DocNumber: string;
  PrivateNote: string;
  GlobalTaxCalculation: 'TaxInclusive';
  Line: Array<{
    DetailType: 'AccountBasedExpenseLineDetail';
    Amount: number;
    Description: string;
    AccountBasedExpenseLineDetail: { AccountRef: QboRef; TaxCodeRef: QboRef; ClassRef: QboRef };
  }>;
}

export interface BillPaymentPayload {
  VendorRef: QboRef;
  DepartmentRef?: QboRef;
  PayType: 'Check' | 'CreditCard';
  CheckPayment?: { BankAccountRef: QboRef; PrintStatus: 'NotSet' };
  CreditCardPayment?: { CCAccountRef: QboRef };
  TotalAmt: number;
  TxnDate: string;
  DocNumber: string;
  PrivateNote: string;
  Line: Array<{ Amount: number; LinkedTxn: Array<{ TxnId: string; TxnType: 'Bill' }> }>;
}

/** The slice of a QuickBooks bill or bill payment that is read back. */
export interface QboEntry {
  Id?: string;
  DocNumber?: string;
  PrivateNote?: string;
  TxnDate?: string;
  TotalAmt?: number;
  Balance?: number;
  VendorRef?: { value?: string };
  DepartmentRef?: { value?: string };
  CheckPayment?: { BankAccountRef?: { value?: string } };
  CreditCardPayment?: { CCAccountRef?: { value?: string } };
  Line?: Array<{
    Amount?: number;
    DetailType?: string;
    LinkedTxn?: Array<{ TxnId?: string; TxnType?: string }>;
    AccountBasedExpenseLineDetail?: { AccountRef?: { value?: string }; TaxCodeRef?: { value?: string }; ClassRef?: { value?: string } };
  }>;
}

export const cents = (v: unknown): number => Math.round(Number(v ?? 0) * 100);
const amount = (c: number): number => c / 100;
export const dollars = (c: number): string =>
  `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Keys in one order, since a payload read back from the database comes with its keys rearranged. */
const ordered = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(ordered);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, ordered(x)]));
};
/** A fingerprint of a payload: the same content gives the same one. */
export const payloadHash = (payload: unknown): string => digest(JSON.stringify(ordered(payload)));

/** The text that shows an entry in QuickBooks is the one Curia sent under this reference. */
export const marker = (key: string): string => `[curia:${key}]`;

/**
 * Reference numbers are at most 21 characters. They are how an entry is found again; whether QuickBooks itself refuses a
 * repeated one depends on the company's settings, so nothing relies on that.
 */
export const billNumber = (report: { id: string; number: number }): string => `CE-${report.number}-${report.id.slice(0, 6)}`;
export const paymentNumber = (paymentIds: string[]): string => `CP-${digest([...paymentIds].sort().join(',')).slice(0, 14)}`;

/** A submitted report as a bill. Every line of a submitted report has its three choices. */
export function billPayload(report: ReportDetail): BillPayload {
  return {
    VendorRef: { value: report.vendor!.id },
    DepartmentRef: { value: report.location.id },
    TxnDate: report.billDate,
    DueDate: report.billDate,
    DocNumber: billNumber(report),
    PrivateNote: `Curia expense report ${report.number} ${marker(report.id)}`,
    GlobalTaxCalculation: 'TaxInclusive',
    Line: report.lines.map(l => ({
      DetailType: 'AccountBasedExpenseLineDetail',
      Amount: amount(l.amountCents),
      Description: `${l.date} ${l.payee || l.description}${l.memo ? ` - ${l.memo}` : ''}`.slice(0, 4000),
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: l.expenseAccount!.id },
        TaxCodeRef: { value: l.taxCode!.id },
        ClassRef: { value: l.qboClass!.id },
      },
    })),
  };
}

export interface PaidBill { billId: string; amountCents: number }

/** One bill payment: money from one account, on one date, against one or more of a vendor's bills. */
export function billPaymentPayload(input: {
  vendorId: string; date: string; docNumber: string; account: { id: string; card: boolean }; bills: PaidBill[];
  /** Given when every bill is at the same location. */
  locationId: string | null;
}): BillPaymentPayload {
  const from = { value: input.account.id };
  return {
    VendorRef: { value: input.vendorId },
    ...(input.locationId ? { DepartmentRef: { value: input.locationId } } : {}),
    ...(input.account.card
      ? { PayType: 'CreditCard' as const, CreditCardPayment: { CCAccountRef: from } }
      // Not queued for printing, which would let QuickBooks renumber it.
      : { PayType: 'Check' as const, CheckPayment: { BankAccountRef: from, PrintStatus: 'NotSet' as const } }),
    TotalAmt: amount(input.bills.reduce((sum, b) => sum + b.amountCents, 0)),
    TxnDate: input.date,
    DocNumber: input.docNumber,
    PrivateNote: `Curia expense repayment ${marker(input.docNumber)}`,
    Line: input.bills.map(b => ({ Amount: amount(b.amountCents), LinkedTxn: [{ TxnId: b.billId, TxnType: 'Bill' }] })),
  };
}

type Lines = NonNullable<QboEntry['Line']>;

/**
 * Whether the lines are booked as sent, in any order. Amounts are left to the total (QuickBooks may report a line net of
 * tax), and a choice QuickBooks does not report back is not held against it.
 */
function sameCoding(held: Lines, sent: BillPayload['Line']): boolean {
  const keys = ['AccountRef', 'TaxCodeRef', 'ClassRef'] as const;
  const reported = keys.filter(k => held.every(l => l.AccountBasedExpenseLineDetail?.[k]?.value !== undefined));
  const code = (detail: Lines[number]['AccountBasedExpenseLineDetail']): string => reported.map(k => detail?.[k]?.value).join('|');
  const left = sent.map(l => code(l.AccountBasedExpenseLineDetail)).sort();
  return held.map(l => code(l.AccountBasedExpenseLineDetail)).sort().every((c, i) => c === left[i]);
}

/** What a bill payment pays, by bill id. */
export function paidByBill(entry: QboEntry): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of entry.Line ?? []) {
    for (const t of line.LinkedTxn ?? []) {
      if (t.TxnType === 'Bill' && t.TxnId) out.set(t.TxnId, (out.get(t.TxnId) ?? 0) + cents(line.Amount));
    }
  }
  return out;
}

/** How the bill QuickBooks holds differs from the one sent; null when it does not. */
export function billProblem(entry: QboEntry, sent: BillPayload, expectedCents: number): string | null {
  const problems: string[] = [];
  if (cents(entry.TotalAmt) !== expectedCents) problems.push(`its total is ${dollars(cents(entry.TotalAmt))}, not ${dollars(expectedCents)}`);
  if (entry.VendorRef?.value !== sent.VendorRef.value) problems.push('its vendor differs');
  if (entry.DepartmentRef?.value !== sent.DepartmentRef.value) problems.push('its location differs');
  if (entry.TxnDate !== undefined && entry.TxnDate !== sent.TxnDate) problems.push(`it is dated ${entry.TxnDate}, not ${sent.TxnDate}`);
  const lines = (entry.Line ?? []).filter(l => l.DetailType === 'AccountBasedExpenseLineDetail');
  if (lines.length !== sent.Line.length) problems.push(`it has ${lines.length} expense lines, not ${sent.Line.length}`);
  else if (!sameCoding(lines, sent.Line)) problems.push('an account, tax code or class differs');
  return problems.length ? `In QuickBooks ${problems.join(', and ')}` : null;
}

/** How a bill payment Curia sent differs from what is held; null when it does not. */
export function paymentProblem(entry: QboEntry, sent: BillPaymentPayload): string | null {
  const problems: string[] = [];
  if (cents(entry.TotalAmt) !== cents(sent.TotalAmt)) problems.push(`its total is ${dollars(cents(entry.TotalAmt))}, not ${dollars(cents(sent.TotalAmt))}`);
  if (entry.VendorRef?.value !== sent.VendorRef.value) problems.push('its vendor differs');
  if (entry.TxnDate !== undefined && entry.TxnDate !== sent.TxnDate) problems.push(`it is dated ${entry.TxnDate}, not ${sent.TxnDate}`);
  const from = entry.CheckPayment?.BankAccountRef?.value ?? entry.CreditCardPayment?.CCAccountRef?.value;
  if (from !== undefined && from !== (sent.CheckPayment?.BankAccountRef ?? sent.CreditCardPayment?.CCAccountRef)?.value) {
    problems.push('it was paid from another account');
  }
  const paid = paidByBill(entry);
  if (sent.Line.some(l => paid.get(l.LinkedTxn[0]!.TxnId) !== cents(l.Amount))) problems.push('it does not pay these bills by these amounts');
  return problems.length ? `In QuickBooks ${problems.join(', and ')}` : null;
}

/**
 * The same for an entry linked from QuickBooks. It may pay other bills too, and more than is counted here, but it must
 * cover everything recorded here against it (`claims`).
 */
export function linkProblem(entry: QboEntry, vendorId: string, claims: PaidBill[]): string | null {
  const problems: string[] = [];
  if (entry.VendorRef?.value !== vendorId) problems.push('its vendor differs');
  const paid = paidByBill(entry);
  const needed = new Map<string, number>();
  for (const c of claims) needed.set(c.billId, (needed.get(c.billId) ?? 0) + c.amountCents);
  if ([...needed].some(([bill, amount_]) => (paid.get(bill) ?? 0) < amount_)) problems.push('it no longer pays these bills by these amounts');
  return problems.length ? `In QuickBooks ${problems.join(', and ')}` : null;
}
