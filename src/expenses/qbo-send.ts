// qbo-send.ts — the only code that writes expense reports to QuickBooks (ADR-077): a Bill for a submitted report and a
// BillPayment for its repayments. It posts nothing else, and only when the owner asks, one entry at a time, after a
// preview whose fingerprint must still match.
//
// Nothing may be created twice. An attempt is saved before QuickBooks is called; QuickBooks is searched for the
// entry's reference number before it is sent; the write is given a limited time and carries a request id that the same
// entry keeps if sent again; and what comes back is compared with what was sent. When the answer is unclear the attempt
// is kept, to be checked or dropped, never assumed. There is no way to send a saved attempt again: after a drop the
// owner previews afresh, so every check is made again.

import { randomUUID } from 'node:crypto';
import type { DbPool, DbPoolClient } from '../db/connection.js';
import type { Logger } from '../logger.js';
import { linesInWindow, queryAll } from '../books/qbo-lines.js';
import type { ServiceAccountInfo } from '../books/books-service-client.js';
import { QboApiError, QboAuthError, type QboConnection } from '../quickbooks/qbo-connection.js';
import { isUuid } from '../util/uuid.js';
import { ExpenseError, locked } from './common.js';
import type { ExpenseStore, ReportDetail } from './expense-store.js';
import { bankState, type BankState } from './payment-store.js';
import { addDays } from './periods.js';
import type { ExpenseQboLists, PaymentAccount } from './qbo-lists.js';
import {
  billPayload, billPaymentPayload, billProblem, cents, dollars, linkProblem, marker, paidByBill, paymentNumber, paymentProblem, payloadHash,
  type BillPayload, type BillPaymentPayload, type PaidBill, type QboEntry,
} from './qbo-payloads.js';

/** A write is abandoned after this long. */
export const WRITE_LIMIT_MS = 60_000;
/** An attempt with no answer can be dropped only after this long, well past the end of its write. */
export const SETTLE_MS = 2 * 60_000;
/** Entries the books agent reports making that can be looked up. */
const AGENT_ENTITIES = new Set(['Purchase', 'Deposit', 'Transfer', 'BillPayment', 'JournalEntry']);
/** How far either side of a payment's date QuickBooks is searched for it. */
const NEARBY_DAYS = 7;
/** How far either side of a bill's date an earlier hand-entered bill is looked for. */
const SIMILAR_DAYS = 45;

type Kind = 'bill' | 'bill_payment';
const ENTITY: Record<Kind, 'Bill' | 'BillPayment'> = { bill: 'Bill', bill_payment: 'BillPayment' };

export type SendWarningKind = 'similar_bill' | 'was_booked' | 'maybe_booked' | 'was_offered';
export interface SendWarning { kind: SendWarningKind; message: string }

export interface SendPreview {
  kind: Kind;
  company: string | null;
  environment: string | null;
  vendor: string;
  date: string;
  docNumber: string;
  totalCents: number;
  lines: Array<{ text: string; amountCents: number }>;
  /** Exactly what would be posted; null while something blocks it. */
  payload: BillPayload | BillPaymentPayload | null;
  hash: string | null;
  /** Reasons it cannot be sent. */
  blockers: string[];
  /** Things to confirm before it is sent. */
  warnings: SendWarning[];
  /** Said, not confirmed. */
  notes: string[];
  /** For a bill payment: where it can come from, the one chosen, and entries already in QuickBooks that could be it. */
  accounts: PaymentAccount[];
  accountId: string | null;
  links: Array<{ qboId: string; date: string; totalCents: number; docNumber: string }>;
}

interface SendRow {
  id: string; kind: Kind; report_id: string | null; vendor_id: string; status: string; linked: boolean; request_id: string;
  doc_number: string; payload: BillPayload | BillPaymentPayload; expected_cents: string; qbo_id: string | null; attempted_at: Date;
}

/** One payment about to be sent, with the bill it pays. */
interface Group {
  vendorId: string;
  vendorName: string;
  date: string;
  paymentIds: string[];
  bills: Array<PaidBill & { reportId: string; reportNumber: number; locationId: string; billTotalCents: number; billPayload: BillPayload }>;
  /** The bank row they came from; null for a payment entered by hand. */
  bank: { id: string; account: string; amountCents: number } | null;
}

/** A QuickBooks entry moving money out of an account. */
interface Moved { key: string; date: string; amountCents: number }
const describeMoved = (m: Moved): string => `${m.key.replace(':', ' ')} on ${m.date} for ${dollars(m.amountCents)}`;

export interface ExpenseSenderDeps {
  pool: DbPool;
  qbo: Pick<QboConnection, 'api' | 'status'>;
  reports: Pick<ExpenseStore, 'report'>;
  lists: Pick<ExpenseQboLists, 'lists'>;
  /** The books service's accounts, to suggest where a bank row was paid from; absent when it is not set up. */
  serviceAccounts?: () => Promise<ServiceAccountInfo[]>;
  logger: Logger;
  now?: () => Date;
}

/** Entry ids are QuickBooks' own numbers: anything else never goes into a query. */
const qboId = (v: string): string => {
  if (!/^\d{1,20}$/.test(v)) throw new ExpenseError('That is not a QuickBooks entry', 'invalid');
  return v;
};

function mustConfirm(warnings: SendWarning[], confirm: unknown): void {
  const done = Array.isArray(confirm) ? confirm : [];
  const left = warnings.filter(w => !done.includes(w.kind));
  if (left.length > 0) throw new ExpenseError(left.map(w => w.message).join('. '), 'conflict', left);
}

export class ExpenseSender {
  constructor(private readonly deps: ExpenseSenderDeps) {}

  // -- reading QuickBooks ----------------------------------------------------------------------------------------

  /** Runs a read, turning a QuickBooks failure into something the owner can act on. */
  private async reading<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (err) {
      if (err instanceof ExpenseError) throw err;
      if (err instanceof QboAuthError) throw new ExpenseError(err.message, 'conflict');
      this.deps.logger.warn({ err }, 'expenses: could not read QuickBooks');
      throw new ExpenseError('QuickBooks could not be read just now: nothing was sent', 'conflict');
    }
  }

  private async byId(kind: Kind, id: string): Promise<QboEntry | null> {
    const rows = await queryAll<QboEntry>(this.deps.qbo, ENTITY[kind], ` where Id = '${qboId(id)}'`);
    return rows[0] ?? null;
  }

  /** The entry carrying a reference number Curia made; `ours` says whether its marker shows Curia sent it. */
  private async byNumber(kind: Kind, docNumber: string, key: string): Promise<{ entry: QboEntry; ours: boolean } | null> {
    if (!/^[A-Za-z0-9-]{1,21}$/.test(docNumber)) throw new ExpenseError('Bad reference number');
    const rows = await queryAll<QboEntry>(this.deps.qbo, ENTITY[kind], ` where DocNumber = '${docNumber}'`);
    const ours = rows.find(r => r.PrivateNote?.includes(marker(key)));
    if (ours) return { entry: ours, ours: true };
    return rows[0] ? { entry: rows[0], ours: false } : null;
  }

  /** Which company the preview is for. Its name is only shown, so failing to read it costs only the name. */
  private async company(): Promise<{ company: string | null; environment: string | null }> {
    const status = await this.deps.qbo.status();
    try {
      const info = (await this.deps.qbo.api('GET', 'query', { query: 'select * from CompanyInfo' })) as {
        QueryResponse?: { CompanyInfo?: Array<{ CompanyName?: string }> };
      };
      return { company: info.QueryResponse?.CompanyInfo?.[0]?.CompanyName ?? null, environment: status.environment ?? null };
    } catch (err) {
      this.deps.logger.warn({ err }, 'expenses: could not read the company name');
      return { company: null, environment: status.environment ?? null };
    }
  }

  // -- the bill --------------------------------------------------------------------------------------------------

  async previewBill(reportId: string): Promise<SendPreview> {
    const report = await this.deps.reports.report(reportId);
    if (report.state === 'draft') throw new ExpenseError('Submit the report before sending it', 'conflict');
    if (report.bill) throw new ExpenseError('This report’s bill has already been sent', 'conflict');
    return this.reading(() => this.billPreviewOf(report));
  }

  private async billPreviewOf(report: ReportDetail): Promise<SendPreview> {
    const lists = await this.deps.lists.lists();
    if (!lists.connected) throw new ExpenseError(lists.message ?? 'QuickBooks is not connected', 'conflict');
    const blockers: string[] = [];
    const warnings: SendWarning[] = [];
    const notes: string[] = [];
    const has = (list: Array<{ id: string }>, id: string) => list.some(x => x.id === id);
    const gone = new Set<string>();
    if (!has(lists.vendors, report.vendor!.id)) gone.add(`vendor ${report.vendor!.name}`);
    if (!has(lists.locations, report.location.id)) gone.add(`location ${report.location.name}`);
    for (const l of report.lines) {
      if (!has(lists.expenseAccounts, l.expenseAccount!.id)) gone.add(`account ${l.expenseAccount!.name}`);
      if (!has(lists.taxCodes, l.taxCode!.id)) gone.add(`tax code ${l.taxCode!.name}`);
      if (!has(lists.classes, l.qboClass!.id)) gone.add(`class ${l.qboClass!.name}`);
    }
    if (gone.size) blockers.push(`No longer in QuickBooks: ${[...gone].join(', ')}. Reopen the report and choose again`);

    const payload = billPayload(report);
    const found = await this.byNumber('bill', payload.DocNumber, report.id);
    if (found && !found.ours) blockers.push(`Another bill in QuickBooks already uses the reference ${payload.DocNumber}`);
    if (found?.ours) notes.push('This bill is already in QuickBooks: sending will only record it here');
    if (!found) {
      const near = await queryAll<QboEntry>(this.deps.qbo, 'Bill',
        ` where TxnDate >= '${addDays(report.billDate, -SIMILAR_DAYS)}' and TxnDate <= '${addDays(report.billDate, SIMILAR_DAYS)}'`);
      for (const b of near.filter(x => x.VendorRef?.value === report.vendor!.id && cents(x.TotalAmt) === report.totalCents)) {
        warnings.push({
          kind: 'similar_bill',
          message: `QuickBooks already has a bill from ${report.vendor!.name} for ${dollars(report.totalCents)} dated ${b.TxnDate ?? 'nearby'}: check it was not entered by hand`,
        });
        break;
      }
    }
    return {
      kind: 'bill',
      ...(await this.company()),
      vendor: report.vendor!.name,
      date: report.billDate,
      docNumber: payload.DocNumber,
      totalCents: report.totalCents,
      lines: report.lines.map(l => ({
        text: `${l.date} ${l.payee || l.description} · ${l.expenseAccount!.name} · ${l.taxCode!.name} · ${l.qboClass!.name}`,
        amountCents: l.amountCents,
      })),
      payload: blockers.length ? null : payload,
      hash: blockers.length ? null : payloadHash({ payload, warnings }),
      blockers, warnings, notes, accounts: [], accountId: null, links: [],
    };
  }

  async sendBill(reportId: string, input: { hash?: unknown; confirm?: unknown }): Promise<void> {
    const preview = await this.previewBill(reportId);
    const payload = this.agreed(preview, input);
    const id = await this.record(async db => {
      const { rows } = await db.query<{ status: string; total_cents: string }>(
        'SELECT status, total_cents::text FROM expense_reports WHERE id = $1 FOR UPDATE', [reportId]);
      if (rows[0]?.status !== 'submitted' || Number(rows[0].total_cents) !== preview.totalCents) {
        throw new ExpenseError('The report changed since the preview: preview it again', 'conflict');
      }
      return this.insert(db, 'bill', reportId, (payload as BillPayload).VendorRef.value, preview.docNumber, payload, preview.totalCents);
    });
    await this.deliver(id);
  }

  // -- bill payments ---------------------------------------------------------------------------------------------

  /**
   * The payments one bill payment would carry: this one, or with a bank row, every unsent part of that row repaying the
   * same payee, so that QuickBooks shows one entry for one movement of money.
   */
  private async group(reportId: string, paymentId: string): Promise<Group> {
    if (!isUuid(reportId) || !isUuid(paymentId)) throw new ExpenseError('No such payment', 'not_found');
    const base = await this.deps.pool.query<{ bank_payment_id: string | null; send_id: string | null; vendor: string }>(
      `SELECT p.bank_payment_id, p.send_id, r.submitted_vendor_id AS vendor
       FROM expense_payments p JOIN expense_reports r ON r.id = p.report_id WHERE p.id = $1 AND p.report_id = $2`, [paymentId, reportId]);
    const first = base.rows[0];
    if (!first) throw new ExpenseError('No such payment', 'not_found');
    if (first.send_id) throw new ExpenseError('This payment has already been sent', 'conflict');
    const { rows } = await this.deps.pool.query<{
      id: string; amount_cents: string; paid_on: string; report_id: string; number: number; location_id: string; total_cents: string;
      vendor_id: string; vendor_name: string; bill_status: string | null; bill_qbo_id: string | null; bill_payload: BillPayload | null;
      bank_id: string | null; account: string | null; bank_cents: string | null;
    }>(
      `SELECT p.id, p.amount_cents::text, p.paid_on::text, r.id AS report_id, r.number, r.location_id, r.total_cents::text,
              r.submitted_vendor_id AS vendor_id, r.submitted_vendor_name AS vendor_name,
              s.status AS bill_status, s.qbo_id AS bill_qbo_id, s.payload AS bill_payload,
              b.id AS bank_id, b.account, b.amount_cents::text AS bank_cents
       FROM expense_payments p
       JOIN expense_reports r ON r.id = p.report_id
       LEFT JOIN expense_sends s ON s.report_id = r.id
       LEFT JOIN expense_bank_payments b ON b.id = p.bank_payment_id
       WHERE p.send_id IS NULL AND (p.id = $1 OR (p.bank_payment_id = $2 AND r.submitted_vendor_id = $3))
       ORDER BY r.number, p.id`,
      [paymentId, first.bank_payment_id, first.vendor]);
    const unbilled = rows.filter(r => r.bill_status !== 'sent' || !r.bill_qbo_id);
    if (unbilled.length) {
      const which = [...new Set(unbilled.map(r => `#${r.number}`))].join(', ');
      throw new ExpenseError(`A payment is applied to a bill: first the bill for report ${which} must be in QuickBooks and match`, 'conflict');
    }
    const one = rows[0]!;
    return {
      vendorId: one.vendor_id,
      vendorName: one.vendor_name,
      date: one.paid_on,
      paymentIds: rows.map(r => r.id),
      bills: rows.map(r => ({
        billId: r.bill_qbo_id!, amountCents: Number(r.amount_cents), reportId: r.report_id, reportNumber: r.number,
        locationId: r.location_id, billTotalCents: Number(r.total_cents), billPayload: r.bill_payload!,
      })),
      bank: one.bank_id === null ? null : { id: one.bank_id, account: one.account!, amountCents: Number(one.bank_cents) },
    };
  }

  /** The account this bank account's repayments were last sent from, or the one the books service pairs it with. */
  private async suggestAccount(group: Group, accounts: PaymentAccount[]): Promise<string | null> {
    if (!group.bank) return null;
    const last = await this.deps.pool.query<{ account: string | null }>(
      `SELECT COALESCE(s.payload #>> '{CheckPayment,BankAccountRef,value}', s.payload #>> '{CreditCardPayment,CCAccountRef,value}') AS account
       FROM expense_sends s JOIN expense_payments p ON p.send_id = s.id JOIN expense_bank_payments b ON b.id = p.bank_payment_id
       WHERE s.kind = 'bill_payment' AND NOT s.linked AND b.account = $1 ORDER BY s.attempted_at DESC LIMIT 1`, [group.bank.account]);
    const used = accounts.find(a => a.id === last.rows[0]?.account);
    if (used) return used.id;
    try {
      const paired = (await this.deps.serviceAccounts?.())?.find(a => a.id === group.bank!.account)?.qbo_account;
      return accounts.find(a => a.name === paired)?.id ?? null;
    } catch (err) {
      this.deps.logger.warn({ err }, 'expenses: the books service accounts could not be read, so none is suggested');
      return null;
    }
  }

  /** How much of each QuickBooks bill payment is already counted here, by entry and then bill. */
  private async claims(db: DbPool | DbPoolClient): Promise<Map<string, PaidBill[]>> {
    const { rows } = await db.query<{ qbo_id: string; linked: boolean; payload: unknown }>(
      `SELECT qbo_id, linked, payload FROM expense_sends WHERE kind = 'bill_payment' AND qbo_id IS NOT NULL`);
    const out = new Map<string, PaidBill[]>();
    for (const r of rows) {
      const bills = r.linked
        ? (r.payload as { bills: PaidBill[] }).bills
        : (r.payload as BillPaymentPayload).Line.map(l => ({ billId: l.LinkedTxn[0]!.TxnId, amountCents: cents(l.Amount) }));
      out.set(r.qbo_id, [...(out.get(r.qbo_id) ?? []), ...bills]);
    }
    return out;
  }

  /** Entries on the account, around the date and for the same money, that are not wholly counted here already. */
  private async alreadyThere(group: Group, account: PaymentAccount): Promise<Moved[]> {
    const claims = await this.claims(this.deps.pool);
    const counted = (id: string): number => (claims.get(id) ?? []).reduce((sum, c) => sum + c.amountCents, 0);
    const wanted = new Set([group.bills.reduce((sum, b) => sum + b.amountCents, 0), ...(group.bank ? [group.bank.amountCents] : [])]);
    const lines = await linesInWindow(this.deps.qbo, new Map([[account.id, 'paid-from']]),
      { start: addDays(group.date, -NEARBY_DAYS), end: addDays(group.date, NEARBY_DAYS) });
    return lines
      .map(l => ({ key: l.id, date: l.date, amountCents: -cents(l.amount) }))
      .filter(m => wanted.has(m.amountCents) && !(m.key.startsWith('BillPayment:') && counted(m.key.slice(12)) >= m.amountCents));
  }

  /** Whether a bill payment pays these bills by at least these amounts, beyond what is already counted against it. */
  private covers(entry: QboEntry, group: Group, counted: PaidBill[]): boolean {
    return !linkProblem(entry, group.vendorId, [...counted, ...group.bills]) && paidByBill(entry).size > 0;
  }

  /** Bill payments already in QuickBooks that could be the one for these payments. */
  private async linkable(group: Group): Promise<SendPreview['links']> {
    const claims = await this.claims(this.deps.pool);
    const found = await queryAll<QboEntry>(this.deps.qbo, 'BillPayment', ` where TxnDate >= '${addDays(group.date, -SIMILAR_DAYS)}'`);
    return found
      .filter(e => e.Id && this.covers(e, group, claims.get(e.Id) ?? []))
      .map(e => ({ qboId: e.Id!, date: e.TxnDate ?? '', totalCents: cents(e.TotalAmt), docNumber: e.DocNumber ?? '' }));
  }

  /** What stands between this money and being booked twice. */
  private async bookedChecks(group: Group, account: PaymentAccount, blockers: string[], warnings: SendWarning[]): Promise<void> {
    const state: BankState | null = group.bank ? await bankState(this.deps.pool, group.bank.id) : null;
    // What the books agent says it made is looked up by its id: while it is there, the money is booked.
    for (const made of state?.posted ?? []) {
      if (!AGENT_ENTITIES.has(made.entity) || !/^\d{1,20}$/.test(made.id)) continue;
      const rows = await queryAll<QboEntry>(this.deps.qbo, made.entity, ` where Id = '${made.id}'`);
      if (rows.length) blockers.push(`The books agent posted this payment as ${made.entity} ${made.id}, which is still in QuickBooks`);
    }
    const there = await this.alreadyThere(group, account);
    const listed = there.map(describeMoved).join('; ');
    // A row the books run found in QuickBooks, with the same money still on that day, is that money.
    if (state?.booked && there.some(m => m.date === group.date)) {
      blockers.push(`QuickBooks still holds this money as ${listed}. Link it if it pays these bills, or remove it in QuickBooks`);
    } else if (there.length) {
      warnings.push({ kind: 'maybe_booked', message: `QuickBooks already has ${listed} on that account: check none of these is this payment` });
    } else if (state?.booked) {
      warnings.push({
        kind: 'was_booked',
        message: `${state.booked}. No entry for the same amount is on that account within ${NEARBY_DAYS} days: check it is not there under another amount, date or account`,
      });
    }
    if (state?.handed) {
      warnings.push({ kind: 'was_offered', message: 'The books agent was handed this row and has not reported: check it did not post it' });
    }
  }

  async previewPayment(reportId: string, paymentId: string, input: { accountId?: unknown } = {}): Promise<SendPreview> {
    const group = await this.group(reportId, paymentId);
    return this.reading(async () => {
      const lists = await this.deps.lists.lists();
      if (!lists.connected) throw new ExpenseError(lists.message ?? 'QuickBooks is not connected', 'conflict');
      const accounts = lists.paymentAccounts;
      const wanted = typeof input.accountId === 'string' && input.accountId ? input.accountId : await this.suggestAccount(group, accounts);
      const account = accounts.find(a => a.id === wanted) ?? null;
      const blockers: string[] = [];
      const warnings: SendWarning[] = [];
      const notes: string[] = [];

      const docNumber = paymentNumber(group.paymentIds);
      const found = await this.byNumber('bill_payment', docNumber, docNumber);
      if (found && !found.ours) blockers.push(`Another payment in QuickBooks already uses the reference ${docNumber}`);
      if (found?.ours) notes.push('This payment is already in QuickBooks: sending will only record it here');
      else {
        // Each bill must still be the one sent, and still owe at least what is about to be paid.
        for (const bill of group.bills) {
          const entry = await this.byId('bill', bill.billId);
          if (!entry) blockers.push(`The bill for report #${bill.reportNumber} is no longer in QuickBooks: refresh that report`);
          else if (billProblem(entry, bill.billPayload, bill.billTotalCents)) {
            blockers.push(`The bill for report #${bill.reportNumber} was changed in QuickBooks: refresh that report`);
          } else if (cents(entry.Balance) < bill.amountCents) {
            blockers.push(`QuickBooks shows only ${dollars(cents(entry.Balance))} still owing on report #${bill.reportNumber}`);
          }
        }
      }

      if (!account) blockers.push('Choose the account it was paid from');
      else if (!found) await this.bookedChecks(group, account, blockers, warnings);

      const total = group.bills.reduce((sum, b) => sum + b.amountCents, 0);
      const locations = new Set(group.bills.map(b => b.locationId));
      const payload = account && !blockers.length
        ? billPaymentPayload({
          vendorId: group.vendorId, date: group.date, docNumber, account,
          bills: group.bills.map(b => ({ billId: b.billId, amountCents: b.amountCents })),
          locationId: locations.size === 1 ? [...locations][0]! : null,
        })
        : null;
      if (group.bank && group.bank.amountCents > total) {
        notes.push(`The bank payment was ${dollars(group.bank.amountCents)}: only the ${dollars(total)} listed here is sent`);
      }
      return {
        kind: 'bill_payment' as const,
        ...(await this.company()),
        vendor: group.vendorName,
        date: group.date,
        docNumber,
        totalCents: total,
        lines: group.bills.map(b => ({ text: `Repays report #${b.reportNumber}`, amountCents: b.amountCents })),
        payload,
        hash: payload ? payloadHash({ payload, warnings }) : null,
        blockers, warnings, notes, accounts, accountId: account?.id ?? null,
        links: await this.linkable(group),
      };
    });
  }

  async sendPayment(reportId: string, paymentId: string, input: { accountId?: unknown; hash?: unknown; confirm?: unknown }): Promise<void> {
    const preview = await this.previewPayment(reportId, paymentId, input);
    const payload = this.agreed(preview, input) as BillPaymentPayload;
    const group = await this.group(reportId, paymentId);
    if (paymentNumber(group.paymentIds) !== preview.docNumber) throw new ExpenseError('The payments changed since the preview: preview again', 'conflict');
    const id = await this.record(async db => {
      const reportIds = [...new Set(group.bills.map(b => b.reportId))];
      const billed = await db.query(`SELECT 1 FROM expense_sends WHERE report_id = ANY($1::uuid[]) AND status = 'sent'`, [reportIds]);
      if (billed.rowCount !== reportIds.length) throw new ExpenseError('A bill changed since the preview: preview again', 'conflict');
      const send = await this.insert(db, 'bill_payment', null, group.vendorId, preview.docNumber, payload, preview.totalCents);
      await this.claim(db, send, group.paymentIds);
      return send;
    });
    await this.deliver(id);
  }

  /** Records a bill payment already in QuickBooks as the one for these payments. Nothing is written there. */
  async link(reportId: string, paymentId: string, input: { qboId?: unknown }): Promise<void> {
    const group = await this.group(reportId, paymentId);
    const wanted = typeof input.qboId === 'string' ? qboId(input.qboId) : '';
    const refused = 'That QuickBooks payment does not pay these bills by these amounts, or is already counted';
    const entry = await this.reading(() => this.byId('bill_payment', wanted));
    if (!entry) throw new ExpenseError(refused, 'conflict');
    const match = { docNumber: entry.DocNumber ?? '' };
    await this.record(async db => {
      // Under the lock, so that two links cannot count the same money.
      if (!this.covers(entry, group, (await this.claims(db)).get(wanted) ?? [])) throw new ExpenseError(refused, 'conflict');
      const send = await this.insert(db, 'bill_payment', null, group.vendorId, match.docNumber.slice(0, 21), {}, group.bills.reduce((s, b) => s + b.amountCents, 0));
      await db.query(`UPDATE expense_sends SET status = 'sent', linked = true, qbo_id = $2, checked_at = now(),
        payload = $3::jsonb WHERE id = $1`, [send, wanted, JSON.stringify({ bills: group.bills.map(b => ({ billId: b.billId, amountCents: b.amountCents })) })]);
      await this.claim(db, send, group.paymentIds);
      return send;
    });
  }

  // -- sending ---------------------------------------------------------------------------------------------------

  /** The previewed payload, if the owner agreed to exactly it and confirmed what needed confirming. */
  private agreed(preview: SendPreview, input: { hash?: unknown; confirm?: unknown }): BillPayload | BillPaymentPayload {
    if (preview.blockers.length || !preview.payload) throw new ExpenseError(preview.blockers.join('. '), 'conflict');
    if (input.hash !== preview.hash) throw new ExpenseError('What would be sent has changed since the preview: preview it again', 'conflict');
    mustConfirm(preview.warnings, input.confirm);
    return preview.payload;
  }

  /** Saves an attempt under the expense lock; two presses cannot both get through. */
  private async record(work: (db: DbPoolClient) => Promise<string>): Promise<string> {
    try {
      return await locked(this.deps.pool, work);
    } catch (err) {
      const e = err as { constraint?: string };
      if (e.constraint === 'expense_sends_one_bill' || e.constraint === 'expense_payment_fixed') {
        throw new ExpenseError('That is already being sent', 'conflict');
      }
      throw err;
    }
  }

  private async insert(db: DbPoolClient, kind: Kind, reportId: string | null, vendorId: string, docNumber: string, payload: object, expected: number): Promise<string> {
    const earlier = await db.query<{ request_id: string }>(
      'DELETE FROM expense_dropped_requests WHERE doc_number = $1 AND payload_hash = $2 RETURNING request_id', [docNumber, payloadHash(payload)]);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO expense_sends (kind, report_id, vendor_id, request_id, doc_number, payload, expected_cents, attempted_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING id`,
      [kind, reportId, vendorId, earlier.rows[0]?.request_id ?? randomUUID(), docNumber, JSON.stringify(payload), expected, this.now()]);
    return rows[0]!.id;
  }

  private async claim(db: DbPoolClient, sendId: string, paymentIds: string[]): Promise<void> {
    const done = await db.query('UPDATE expense_payments SET send_id = $1 WHERE id = ANY($2::uuid[]) AND send_id IS NULL', [sendId, paymentIds]);
    if (done.rowCount !== paymentIds.length) throw new ExpenseError('The payments changed: preview again', 'conflict');
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async load(sendId: string): Promise<SendRow> {
    if (!isUuid(sendId)) throw new ExpenseError('No such entry', 'not_found');
    const { rows } = await this.deps.pool.query<SendRow>(
      `SELECT id, kind, report_id, vendor_id, status, linked, request_id, doc_number, payload, expected_cents::text, qbo_id, attempted_at
       FROM expense_sends WHERE id = $1`, [sendId]);
    if (!rows[0]) throw new ExpenseError('No such entry', 'not_found');
    return rows[0];
  }

  /** The reference whose marker shows an entry is this attempt's. */
  private key(send: SendRow): string {
    return send.kind === 'bill' ? send.report_id! : send.doc_number;
  }

  private async problemWith(send: SendRow, entry: QboEntry): Promise<string | null> {
    if (send.kind === 'bill') return billProblem(entry, send.payload as BillPayload, Number(send.expected_cents));
    if (!send.linked) return paymentProblem(entry, send.payload as BillPaymentPayload);
    return linkProblem(entry, send.vendor_id, (await this.claims(this.deps.pool)).get(send.qbo_id!) ?? []);
  }

  /** Records what QuickBooks holds for an attempt; returns how it differs from what was sent. */
  private async settle(send: SendRow, entry: QboEntry): Promise<string | null> {
    const problem = await this.problemWith(send, entry);
    const done = await this.deps.pool.query(
      'UPDATE expense_sends SET status = $2, qbo_id = $3, problem = $4, checked_at = $5 WHERE id = $1',
      [send.id, problem ? 'mismatch' : 'sent', entry.Id, problem, this.now()]);
    if (!done.rowCount) {
      this.deps.logger.error({ kind: send.kind, qboId: entry.Id }, 'expenses: an entry is in QuickBooks but its attempt is gone');
      throw new ExpenseError(`QuickBooks holds ${ENTITY[send.kind]} ${entry.Id}, but the attempt was dropped here: preview again to record it`, 'conflict');
    }
    this.deps.logger.info({ kind: send.kind, qboId: entry.Id, matches: !problem }, 'expenses: entry recorded from QuickBooks');
    return problem;
  }

  /** Only an attempt still without an answer can be marked so. */
  private async unclear(send: SendRow, problem: string): Promise<void> {
    await this.deps.pool.query(
      `UPDATE expense_sends SET status = 'unclear', problem = $2, checked_at = $3 WHERE id = $1 AND status IN ('sending', 'unclear')`,
      [send.id, problem, this.now()]);
  }

  private async drop(sendId: string): Promise<void> {
    await locked(this.deps.pool, async db => { await db.query('DELETE FROM expense_sends WHERE id = $1', [sendId]); return ''; });
  }

  /** Posts a saved attempt, unless QuickBooks already holds it. */
  private async deliver(sendId: string): Promise<void> {
    const send = await this.load(sendId);
    const CHECK = 'No clear answer from QuickBooks: press Check QuickBooks before doing anything else';
    let found: { entry: QboEntry; ours: boolean } | null;
    try {
      found = await this.byNumber(send.kind, send.doc_number, this.key(send));
    } catch (err) {
      this.deps.logger.warn({ err }, 'expenses: could not search QuickBooks before sending');
      await this.drop(send.id);
      throw new ExpenseError('QuickBooks could not be read just now: nothing was sent', 'conflict');
    }
    if (found?.ours) { await this.settle(send, found.entry); return; }
    if (found) {
      await this.drop(send.id);
      throw new ExpenseError(`Another entry in QuickBooks already uses the reference ${send.doc_number}: nothing was sent`, 'conflict');
    }

    // Time the attempt from the write itself, and write only if it is still here and still waiting.
    const claimed = await this.deps.pool.query(
      `UPDATE expense_sends SET attempted_at = $3 WHERE id = $1 AND status = 'sending' AND attempted_at = $2`,
      [send.id, send.attempted_at, this.now()]);
    if (!claimed.rowCount) throw new ExpenseError('That attempt changed before it was sent: nothing was sent', 'conflict');

    let entry: QboEntry | undefined;
    try {
      // The only write: a Bill or a BillPayment, carrying this attempt's request id.
      const reply = await this.deps.qbo.api('POST', send.kind === 'bill' ? 'bill' : 'billpayment', { requestid: send.request_id }, send.payload,
        AbortSignal.timeout(WRITE_LIMIT_MS));
      entry = (reply as Record<string, QboEntry | undefined>)[ENTITY[send.kind]];
    } catch (err) {
      this.deps.logger.warn({ err, kind: send.kind }, 'expenses: sending to QuickBooks failed');
      const refused = err instanceof QboApiError && err.status >= 400 && err.status < 500 && err.status !== 429;
      if (!refused) {
        await this.unclear(send, err instanceof Error ? err.message.slice(0, 300) : 'No answer');
        throw new ExpenseError(CHECK, 'conflict');
      }
      // A refusal can follow a try that did get through, so look once more before believing nothing was made.
      const made = await this.byNumber(send.kind, send.doc_number, this.key(send)).catch(async (searchError: unknown) => {
        this.deps.logger.warn({ err: searchError }, 'expenses: could not search QuickBooks after a refusal');
        await this.unclear(send, (err as Error).message.slice(0, 300));
        throw new ExpenseError(CHECK, 'conflict');
      });
      if (made?.ours) { await this.settle(send, made.entry); return; }
      await this.drop(send.id);
      throw new ExpenseError(`QuickBooks refused it, so nothing was created. ${(err as Error).message}`, 'conflict');
    }
    if (!entry?.Id) {
      await this.unclear(send, 'QuickBooks answered without the new entry');
      throw new ExpenseError(CHECK, 'conflict');
    }
    await this.settle(send, entry);
  }

  // -- afterwards ------------------------------------------------------------------------------------------------

  private waiting(send: SendRow): boolean {
    return send.status === 'sending' || send.status === 'unclear';
  }

  /** Looks in QuickBooks for an attempt with no recorded answer. */
  async check(sendId: string): Promise<void> {
    const send = await this.load(sendId);
    if (!this.waiting(send)) throw new ExpenseError('There is nothing to check', 'conflict');
    const found = await this.reading(() => this.byNumber(send.kind, send.doc_number, this.key(send)));
    if (found?.ours) await this.settle(send, found.entry);
    else await this.unclear(send, 'Not found in QuickBooks. Look there too, then drop this attempt to preview it again');
  }

  /**
   * Forgets a send: an attempt that QuickBooks does not hold, an entry since removed there, or a link made here.
   * Nothing in QuickBooks is touched.
   */
  async discard(sendId: string): Promise<void> {
    const send = await this.load(sendId);
    if (this.waiting(send)) {
      if (this.now().getTime() - send.attempted_at.getTime() < SETTLE_MS) {
        throw new ExpenseError('Give the try two minutes to answer, then drop it', 'conflict');
      }
      const found = await this.reading(() => this.byNumber(send.kind, send.doc_number, this.key(send)));
      if (found?.ours) {
        await this.settle(send, found.entry);
        throw new ExpenseError('It is in QuickBooks, and is now recorded here', 'conflict');
      }
    } else if (send.status !== 'gone' && !send.linked) {
      throw new ExpenseError('It is in QuickBooks: remove it there, then refresh from QuickBooks', 'conflict');
    }
    await locked(this.deps.pool, async db => {
      if (send.kind === 'bill') {
        const paid = await db.query('SELECT 1 FROM expense_payments WHERE report_id = $1 AND send_id IS NOT NULL', [send.report_id]);
        if (paid.rowCount) throw new ExpenseError('Payments of this bill are recorded as sent: remove those first', 'conflict');
      }
      // Only as it was when looked at.
      const done = await db.query('DELETE FROM expense_sends WHERE id = $1 AND status = $2 AND attempted_at = $3',
        [send.id, send.status, send.attempted_at]);
      if (!done.rowCount) throw new ExpenseError('That changed while it was being checked: look again', 'conflict');
      if (this.waiting(send)) {
        await db.query(
          `INSERT INTO expense_dropped_requests (doc_number, payload_hash, request_id) VALUES ($1, $2, $3)
           ON CONFLICT (doc_number, payload_hash) DO UPDATE SET request_id = EXCLUDED.request_id`,
          [send.doc_number, payloadHash(send.payload), send.request_id]);
      }
      return '';
    });
  }

  /** Reads this report's bill and bill payments back from QuickBooks and notes what no longer agrees. Writes nothing there. */
  async refresh(reportId: string): Promise<void> {
    const report = await this.deps.reports.report(reportId);
    const ids = [report.bill?.id, ...report.payments.map(p => p.send?.id)].filter((id): id is string => !!id);
    await this.reading(async () => {
      for (const id of new Set(ids)) {
        const send = await this.load(id);
        if (!send.qbo_id) continue;
        const entry = await this.byId(send.kind, send.qbo_id);
        if (!entry) {
          await this.deps.pool.query(`UPDATE expense_sends SET status = 'gone', problem = 'No longer in QuickBooks', checked_at = $2 WHERE id = $1`,
            [id, this.now()]);
          continue;
        }
        if (await this.settle(send, entry) || send.kind !== 'bill') continue;
        const sent = await this.deps.pool.query<{ paid: string }>(
          `SELECT COALESCE(sum(p.amount_cents), 0)::text AS paid FROM expense_payments p JOIN expense_sends s ON s.id = p.send_id
           WHERE p.report_id = $1 AND s.status IN ('sent', 'mismatch')`, [reportId]);
        const expected = Number(send.expected_cents) - Number(sent.rows[0]!.paid);
        if (cents(entry.Balance) !== expected) {
          await this.deps.pool.query('UPDATE expense_sends SET problem = $2 WHERE id = $1', [id,
            `QuickBooks shows ${dollars(cents(entry.Balance))} still owing, where the payments sent from here leave ${dollars(expected)}: something was paid or credited there`]);
        }
      }
    });
  }
}
