// payment-store.ts — what the company has paid back on expense reports (ADR-076).
//
// A payment is either a Company Books bank row (all or part of it) or one entered by hand. While any of a bank row is
// applied, that row is held back from the books agent (see books_row_held in migration 144), so the agent never books a
// repayment as an ordinary expense. The same bank transaction can sit in more than one batch under different row ids;
// copies are recognised by account, the bank's transaction id and the amount, and every copy counts.

import type { DbPool, DbPoolClient } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { ExpenseError, locked, type PaymentWarning } from './common.js';
import { isDay } from './periods.js';

const MAX_NOTE = 200;
/** How many money-out rows are looked at, newest first, and how many are offered. */
const SCAN = 3000;
const OFFERED = 300;
/** What the books run says when it found a bank row among the QuickBooks entries. */
const FOUND_IN_QUICKBOOKS = ['already booked', 'TIMING', 'AMOUNT DIFFERS', 'DATE DIFFERS'];

/** A bank row money could be taken from. */
export interface BankRow {
  batchId: string;
  rowId: string;
  account: string;
  date: string;
  description: string;
  amountCents: number;
  remainingCents: number;
  /** Approved and waiting for the books agent: it cannot be applied until the approval is undone. */
  waitingForAgent: boolean;
  /** What to check before applying it. */
  notes: string[];
}

interface Copy {
  batch_id: string; row_id: string; account: string; date: string; description: string; fitid: string;
  cents: string | null; decision: string; result_status: string | null; offered: boolean; qbo_status: string | null;
  result_entity: string | null; result_id: string | null;
}

const COPY = `r.batch_id, r.row_id, COALESCE(r.data ->> 'account', '') AS account, COALESCE(r.data ->> 'date', '') AS date,
  COALESCE(r.data ->> 'description', '') AS description, COALESCE(r.data ->> 'fitid', '') AS fitid,
  books_row_cents(r.data ->> 'amount')::text AS cents, r.decision, r.result ->> 'status' AS result_status,
  r.offered_at IS NOT NULL AS offered, r.data ->> 'qbo_status' AS qbo_status,
  r.result ->> 'entity' AS result_entity, r.result ->> 'qbo_id' AS result_id`;

interface BankPaymentRow {
  id: string; batch_id: string; row_id: string; fitid: string | null; account: string;
  amount_cents: string; applied_cents: string; booked_note: string | null;
}

/** Two rows with this the same are one bank transaction. */
const identity = (account: string, fitid: string | null, cents: number, batchId: string, rowId: string): string =>
  fitid ? `bank\u0000${account}\u0000${fitid}\u0000${cents}` : `row\u0000${batchId}\u0000${rowId}`;

function stateOf(copies: Copy[]): { waiting: boolean; booked: string | null; handed: boolean } {
  const posted = copies.some(c => c.result_status === 'posted');
  const skipped = copies.some(c => c.result_status === 'skipped');
  const found = copies.find(c => c.qbo_status && FOUND_IN_QUICKBOOKS.includes(c.qbo_status))?.qbo_status;
  return {
    waiting: copies.some(c => c.decision === 'approved' && !c.result_status),
    booked: posted ? 'The books agent already posted it to QuickBooks'
      : skipped ? 'The books agent skipped it, which usually means QuickBooks already has it'
        : found ? `The books run found it in QuickBooks (${found})` : null,
    handed: copies.some(c => c.offered && !c.result_status && c.decision !== 'approved'),
  };
}

const HANDED = 'This row was approved earlier and may have reached the books agent: check QuickBooks';

/** What the batches say about an applied bank payment now, which can be more than when it was applied. */
export interface BankState {
  /** Why QuickBooks may already hold it. */
  booked: string | null;
  /** True when the books agent may have it without having reported. */
  handed: boolean;
  /** Entries the books agent reports having made for it. */
  posted: Array<{ entity: string; id: string }>;
}

export async function bankState(db: DbPool | DbPoolClient, bankPaymentId: string): Promise<BankState> {
  const { rows } = await db.query<Copy & { noted: string | null }>(
    `SELECT ${COPY}, b.booked_note AS noted FROM expense_bank_payments b JOIN books_batch_rows r
       ON (r.batch_id = b.batch_id AND r.row_id = b.row_id)
       OR (b.fitid IS NOT NULL AND r.data ->> 'account' = b.account AND r.data ->> 'fitid' = b.fitid
           AND books_row_cents(r.data ->> 'amount') = -b.amount_cents)
     WHERE b.id = $1`, [bankPaymentId]);
  const state = stateOf(rows);
  return {
    booked: state.booked ?? rows[0]?.noted ?? null,
    handed: state.handed,
    posted: rows.filter(r => r.result_status === 'posted' && r.result_entity && r.result_id)
      .map(r => ({ entity: r.result_entity!, id: r.result_id! })),
  };
}
const dollars = (cents: number): string => `$${(cents / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function wholeCents(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new ExpenseError('amountCents must be a whole number of cents above zero');
  return v;
}

function confirmed(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function mustConfirm(warnings: PaymentWarning[], confirm: unknown): void {
  const done = confirmed(confirm);
  const left = warnings.filter(w => !done.includes(w.kind));
  if (left.length > 0) throw new ExpenseError(left.map(w => w.message).join('. '), 'conflict', left);
}

export class PaymentStore {
  constructor(private readonly pool: DbPool) {}

  /** The submitted report a payment goes on, and what it is still owed. */
  private async owed(db: DbPoolClient, reportId: string, amount: number): Promise<void> {
    if (!isUuid(reportId)) throw new ExpenseError('No such report', 'not_found');
    const { rows } = await db.query<{ status: string; total_cents: string; paid_cents: string }>(
      'SELECT status, total_cents::text, paid_cents::text FROM expense_reports WHERE id = $1 FOR UPDATE', [reportId]);
    const r = rows[0];
    if (!r) throw new ExpenseError('No such report', 'not_found');
    if (r.status !== 'submitted') throw new ExpenseError('Submit the report before recording payments', 'conflict');
    const left = Number(r.total_cents) - Number(r.paid_cents);
    if (amount > left) throw new ExpenseError(`That is more than the report is still owed (${dollars(left)})`);
  }

  /** Applies all or part of a bank row to a report. */
  async applyBankRow(reportId: string, input: { batchId?: unknown; rowId?: unknown; amountCents?: unknown; confirm?: unknown }): Promise<void> {
    const { batchId, rowId } = input;
    if (typeof batchId !== 'string' || typeof rowId !== 'string' || batchId.length > 64 || rowId.length > 100) {
      throw new ExpenseError('Choose a bank row');
    }
    const amount = wholeCents(input.amountCents);
    await locked(this.pool, async db => {
      await this.owed(db, reportId, amount);
      const found = await db.query<Copy>(`SELECT ${COPY} FROM books_batch_rows r WHERE r.batch_id = $1 AND r.row_id = $2`, [batchId, rowId]);
      const row = found.rows[0];
      if (!row) throw new ExpenseError('No such bank row', 'not_found');
      const signed = row.cents === null ? null : Number(row.cents);
      if (signed === null || signed >= 0) throw new ExpenseError('Only money paid out can repay a report');
      if (!isDay(row.date)) throw new ExpenseError('That bank row has no usable date');
      const whole = -signed;

      const copies = row.fitid
        ? (await db.query<Copy>(
          `SELECT ${COPY} FROM books_batch_rows r
           WHERE (r.batch_id = $1 AND r.row_id = $2)
              OR (r.data ->> 'account' = $3 AND r.data ->> 'fitid' = $4 AND books_row_cents(r.data ->> 'amount') = $5)`,
          [batchId, rowId, row.account, row.fitid, signed])).rows
        : [row];
      const state = stateOf(copies);
      if (state.waiting) throw new ExpenseError('That row is approved and waiting for the books agent: undo the approval first', 'conflict');

      const { rows: known } = await db.query<BankPaymentRow>(
        `SELECT b.id, b.batch_id, b.row_id, b.fitid, b.account, b.amount_cents::text, b.applied_cents::text, b.booked_note
         FROM expense_bank_payments b
         WHERE (b.batch_id, b.row_id) IN (SELECT * FROM unnest($1::text[], $2::text[]))
            OR (b.fitid = NULLIF($3, '') AND b.account = $4 AND b.amount_cents = $5)
         ORDER BY b.id LIMIT 1`,
        [copies.map(c => c.batch_id), copies.map(c => c.row_id), row.fitid, row.account, whole]);
      const bank = known[0];
      if (bank) {
        const again = await db.query('SELECT 1 FROM expense_payments WHERE report_id = $1 AND bank_payment_id = $2', [reportId, bank.id]);
        if (again.rowCount) throw new ExpenseError('This bank payment is already on this report: remove it to change the amount', 'conflict');
      }
      const remaining = bank ? Number(bank.amount_cents) - Number(bank.applied_cents) : whole;
      if (amount > remaining) throw new ExpenseError(`Only ${dollars(remaining)} of that bank payment is left`);

      const warnings: PaymentWarning[] = [];
      if (state.booked) {
        warnings.push({ kind: 'already_booked', message: `${state.booked}. Curia checks QuickBooks again before sending it there` });
      }
      if (state.handed) warnings.push({ kind: 'offered_to_agent', message: HANDED });
      if (!bank) {
        const twin = await db.query(
          `SELECT 1 FROM expense_bank_payments WHERE account = $1 AND txn_date = $2::date AND amount_cents = $3
           UNION ALL
           SELECT 1 FROM expense_payments WHERE bank_payment_id IS NULL AND paid_on = $2::date AND amount_cents IN ($3, $4)`,
          [row.account, row.date, whole, amount]);
        if (twin.rowCount) {
          warnings.push({ kind: 'duplicate', message: `A payment of that amount on ${row.date} is already recorded: check this is not the same one` });
        }
      }
      mustConfirm(warnings, input.confirm);

      let bankId = bank?.id;
      if (!bankId) {
        const made = await db.query<{ id: string }>(
          `INSERT INTO expense_bank_payments (batch_id, row_id, fitid, account, txn_date, description, amount_cents, booked_note)
           VALUES ($1, $2, NULLIF($3, ''), $4, $5, $6, $7, $8) RETURNING id`,
          [batchId, rowId, row.fitid, row.account, row.date, row.description.slice(0, 500), whole, state.booked]);
        bankId = made.rows[0]!.id;
      } else if (state.booked && !bank!.booked_note) {
        await db.query('UPDATE expense_bank_payments SET booked_note = $2 WHERE id = $1', [bankId, state.booked]);
      }
      await db.query('INSERT INTO expense_payments (report_id, bank_payment_id, amount_cents, paid_on) VALUES ($1, $2, $3, $4)',
        [reportId, bankId, amount, row.date]);
    });
  }

  /** A payment that is not in any uploaded bank file. */
  async addManual(reportId: string, input: { amountCents?: unknown; paidOn?: unknown; note?: unknown; confirm?: unknown }): Promise<void> {
    const amount = wholeCents(input.amountCents);
    const { paidOn } = input;
    const note = typeof input.note === 'string' ? input.note.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
    if (!isDay(paidOn)) throw new ExpenseError('paidOn must be a date, YYYY-MM-DD');
    if (note.length > MAX_NOTE) throw new ExpenseError(`A note is at most ${MAX_NOTE} characters`);
    await locked(this.pool, async db => {
      await this.owed(db, reportId, amount);
      const twin = await db.query(
        `SELECT 1 FROM expense_bank_payments WHERE txn_date = $1::date AND amount_cents = $2
         UNION ALL SELECT 1 FROM expense_payments WHERE paid_on = $1::date AND amount_cents = $2`, [paidOn, amount]);
      if (twin.rowCount) {
        mustConfirm([{ kind: 'duplicate', message: `A payment of that amount on ${paidOn} is already recorded: check this is not the same one` }], input.confirm);
      }
      await db.query('INSERT INTO expense_payments (report_id, amount_cents, paid_on, note) VALUES ($1, $2, $3, $4)', [reportId, amount, paidOn, note]);
    });
  }

  /** Takes a payment off, unless it is in QuickBooks. A bank row with nothing left applied is no longer held. */
  async remove(reportId: string, paymentId: string): Promise<void> {
    if (!isUuid(reportId) || !isUuid(paymentId)) throw new ExpenseError('No such payment', 'not_found');
    await locked(this.pool, async db => {
      const sent = await db.query('SELECT 1 FROM expense_payments WHERE id = $1 AND report_id = $2 AND send_id IS NOT NULL', [paymentId, reportId]);
      if (sent.rowCount) throw new ExpenseError('That payment is in QuickBooks: remove it there, then refresh from QuickBooks', 'conflict');
      const { rows } = await db.query<{ bank_payment_id: string | null }>(
        'DELETE FROM expense_payments WHERE id = $1 AND report_id = $2 RETURNING bank_payment_id', [paymentId, reportId]);
      if (!rows[0]) throw new ExpenseError('No such payment', 'not_found');
      if (rows[0].bank_payment_id) {
        await db.query('DELETE FROM expense_bank_payments WHERE id = $1 AND applied_cents = 0', [rows[0].bank_payment_id]);
      }
    });
  }

  /** Money paid out in the bank files that still has some left to apply, newest first. One entry per bank transaction. */
  async bankRows(): Promise<BankRow[]> {
    const [{ rows }, { rows: payments }] = await Promise.all([
      this.pool.query<Copy>(
        `SELECT ${COPY} FROM books_batch_rows r JOIN books_batches b USING (batch_id)
         WHERE books_row_cents(r.data ->> 'amount') < 0
         ORDER BY r.data ->> 'date' DESC, b.created_at DESC, r.batch_id, r.row_id LIMIT $1`, [SCAN]),
      this.pool.query<BankPaymentRow>(
        'SELECT id, batch_id, row_id, fitid, account, amount_cents::text, applied_cents::text, booked_note FROM expense_bank_payments'),
    ]);
    const applied = new Map<string, BankPaymentRow>();
    for (const p of payments) {
      applied.set(identity(p.account, null, 0, p.batch_id, p.row_id), p);
      if (p.fitid) applied.set(identity(p.account, p.fitid, Number(p.amount_cents), p.batch_id, p.row_id), p);
    }
    const groups = new Map<string, Copy[]>();
    for (const c of rows) {
      if (!isDay(c.date)) continue;
      const key = identity(c.account, c.fitid, -Number(c.cents), c.batch_id, c.row_id);
      const group = groups.get(key);
      if (group) group.push(c);
      else groups.set(key, [c]);
    }
    const out: BankRow[] = [];
    for (const [key, copies] of groups) {
      const first = copies[0]!;
      const amount = -Number(first.cents);
      const held = applied.get(key) ?? copies.map(c => applied.get(identity(c.account, null, 0, c.batch_id, c.row_id))).find(Boolean);
      const remaining = held ? Number(held.amount_cents) - Number(held.applied_cents) : amount;
      if (remaining <= 0) continue;
      const state = stateOf(copies);
      out.push({
        batchId: first.batch_id, rowId: first.row_id, account: first.account, date: first.date, description: first.description,
        amountCents: amount, remainingCents: remaining, waitingForAgent: state.waiting,
        notes: [state.booked, state.handed ? HANDED : null].filter((n): n is string => n !== null),
      });
      if (out.length === OFFERED) break;
    }
    return out;
  }
}
