// expense-store.ts — expense reports for company expenses the owner paid personally (ADR-076). Owner-only data.
//
// Draft reports are not made by hand: `rebuild` derives them from the budget. There is one draft per period, QuickBooks
// location and account label, holding every transaction in a company-expense category that is not yet on a submitted
// report. It can be run any number of times; what the owner chose on a line (account, tax code, class, memo, receipt,
// moved later) stays with the line. A submitted report is fixed and keeps its own copy of everything.

import type { DbPool, DbPoolClient } from '../db/connection.js';
import { isUuid } from '../util/uuid.js';
import { ExpenseError, locked } from './common.js';
import { FREQUENCIES, addDays, isDay, periodOf, todayIn, type Frequency, type Period } from './periods.js';

export const MAX_MEMO = 500;

/** Something chosen from a QuickBooks list: its id there, and its name when it was chosen. */
export interface Ref { id: string; name: string }

/** The QuickBooks choices on a category or a line, and the columns they are kept in. */
const LINE_REFS = { expenseAccount: 'account', taxCode: 'tax_code', qboClass: 'class' } as const;
const CATEGORY_REFS = { location: 'location', ...LINE_REFS } as const;
export type LineRefKey = keyof typeof LINE_REFS;
export type CategoryRefKey = keyof typeof CATEGORY_REFS;
const LINE_REF_LABELS: Record<LineRefKey, string> = { expenseAccount: 'an expense account', taxCode: 'a tax code', qboClass: 'a class' };

export type CategorySetting = { categoryId: string } & Record<CategoryRefKey, Ref | null>;

export interface ExpenseSettings { frequency: Frequency; startDate: string }

export type ReportState = 'draft' | 'submitted' | 'part_paid' | 'paid';

export type SendStatus = 'sending' | 'unclear' | 'sent' | 'mismatch' | 'gone';

/** Something sent to QuickBooks, or linked to an entry already there. */
export interface SendInfo {
  id: string;
  status: SendStatus;
  /** True when the entry was already in QuickBooks and was recorded, not sent. */
  linked: boolean;
  docNumber: string;
  qboId: string | null;
  problem: string | null;
  attemptedAt: string;
}

export interface ReportSummary {
  id: string;
  number: number;
  periodStart: string;
  periodEnd: string;
  location: Ref;
  label: Ref | null;
  /** Who is repaid: fixed on a submitted report; a draft's own choice, else its label's. */
  vendor: Ref | null;
  /** The date the bill will carry: a draft's own choice, else its latest expense date. */
  billDate: string;
  state: ReportState;
  totalCents: number;
  paidCents: number;
  outstandingCents: number;
  lineCount: number;
  /** Lines of a submitted report whose budget category has since changed. */
  changedCount: number;
  /** Where its bill stands in QuickBooks; null when it has not been sent. */
  billStatus: SendStatus | null;
}

export interface ReportLine extends Record<LineRefKey, Ref | null> {
  id: string;
  transactionId: string;
  date: string;
  account: string;
  payee: string;
  description: string;
  /** What is owed: a refund is negative. */
  amountCents: number;
  categoryName: string;
  /** True when the line is one part of a split transaction: its amount is that part's, not the whole transaction's. */
  splitPart: boolean;
  /** Which of the QuickBooks choices were made on this line, not inherited from the category. */
  own: Record<LineRefKey, boolean>;
  memo: string;
  receiptKept: boolean;
  /** True when the owner moved it to a later report. */
  moved: boolean;
  changes: string[];
}

export interface ReportPayment {
  id: string;
  amountCents: number;
  paidOn: string;
  note: string;
  /** The bank row it came from; null when entered by hand. */
  bank: { batchId: string; rowId: string; account: string; description: string; amountCents: number; bookedNote: string | null } | null;
  /** The bill payment that carries it in QuickBooks, if any. */
  send: SendInfo | null;
}

export interface ReportDetail extends ReportSummary {
  /** A draft's own payee and date, when set. */
  ownVendor: boolean;
  ownBillDate: boolean;
  lines: ReportLine[];
  payments: ReportPayment[];
  /** Its bill in QuickBooks, if sent. */
  bill: SendInfo | null;
}

export interface ExpenseOverview {
  settings: ExpenseSettings;
  reports: ReportSummary[];
  labels: Array<{ id: string; name: string; vendor: Ref | null }>;
  attention: {
    /** Company-expense categories with no location: nothing in them reaches a report. */
    noLocation: Array<{ categoryId: string; name: string; transactions: number }>;
    /** Accounts with expenses waiting and no label: their drafts need a payee chosen by hand. */
    unlabelled: Array<{ account: string; transactions: number }>;
  };
  leftOff: Array<{ transactionId: string; date: string; account: string; payee: string; amountCents: number }>;
}

const ref = (id: string | null, name: string | null): Ref | null => (id !== null && name !== null ? { id, name } : null);

/** A send as selected with `sendColumns`. */
interface SendRow {
  send_id: string | null; send_status: SendStatus | null; send_linked: boolean | null; send_doc: string | null;
  send_qbo_id: string | null; send_problem: string | null; send_at: Date | null;
}
const sendColumns = (s: string): string => `${s}.id AS send_id, ${s}.status AS send_status, ${s}.linked AS send_linked, ${s}.doc_number AS send_doc,
  ${s}.qbo_id AS send_qbo_id, ${s}.problem AS send_problem, ${s}.attempted_at AS send_at`;
const toSend = (r: SendRow): SendInfo | null => (r.send_id === null ? null : {
  id: r.send_id, status: r.send_status!, linked: r.send_linked!, docNumber: r.send_doc!, qboId: r.send_qbo_id, problem: r.send_problem,
  attemptedAt: r.send_at!.toISOString(),
});

interface Candidate {
  transaction_id: string; txn_date: string; account: string; payee: string; description: string; amount_cents: number;
  category_id: string; category_name: string; location_id: string; location_name: string;
  label_id: string | null; label_name: string | null; line_id: string | null; not_before: string | null;
  /** The part's category when this is one part of a split transaction (ADR-094); null for a whole transaction. */
  part_category_id: string | null;
}

interface ReportRow {
  id: string; number: number; period_start: string; period_end: string; location_id: string; location_name: string;
  label_id: string | null; label_name: string | null; status: 'draft' | 'submitted';
  vendor_id: string | null; vendor_name: string | null; bill_date: string | null;
  submitted_vendor_id: string | null; submitted_vendor_name: string | null; submitted_bill_date: string | null;
  label_vendor_id: string | null; label_vendor_name: string | null;
  total_cents: string; paid_cents: string; line_count: string; latest: string | null; changed: string;
  bill_status: SendStatus | null;
}

/**
 * Where a line's money sits in the budget now: the transaction's category, or for a line that is one part of a split, that
 * part's category while the split still has it. Needs `line`, `t` (its transaction) and `part` (LINE_PART) joined.
 */
const NOW_CATEGORY = `(CASE WHEN line.part_category_id IS NULL THEN t.category_id ELSE part.category_id END)`;
const LINE_PART = `LEFT JOIN budget_transaction_splits part ON part.transaction_id = line.transaction_id AND part.category_id = line.part_category_id`;
/** A part line whose part has a different amount now, or is gone. */
const PART_CHANGED = `(line.part_category_id IS NOT NULL AND part.amount_cents IS DISTINCT FROM -line.amount_cents)`;
/** A submitted line whose transaction no longer sits where it did. */
const CHANGED = `(${NOW_CATEGORY} IS DISTINCT FROM line.category_id OR cs.location_id IS DISTINCT FROM r.location_id OR ${PART_CHANGED})`;

const REPORTS = `SELECT r.id, r.number, r.period_start::text, r.period_end::text, r.location_id, r.location_name, r.label_id, r.label_name,
    r.status, r.vendor_id, r.vendor_name, r.bill_date::text, r.submitted_vendor_id, r.submitted_vendor_name, r.submitted_bill_date::text,
    lv.vendor_id AS label_vendor_id, lv.vendor_name AS label_vendor_name, r.total_cents::text, r.paid_cents::text,
    count(line.id)::text AS line_count, max(line.txn_date)::text AS latest,
    (count(line.id) FILTER (WHERE r.status = 'submitted' AND ${CHANGED}))::text AS changed,
    (SELECT s.status FROM expense_sends s WHERE s.report_id = r.id) AS bill_status
  FROM expense_reports r
  LEFT JOIN expense_label_vendors lv ON lv.label_id = r.label_id
  LEFT JOIN expense_report_lines line ON line.report_id = r.id
  LEFT JOIN budget_transactions t ON t.id = line.transaction_id
  ${LINE_PART}
  LEFT JOIN expense_category_settings cs ON cs.category_id = ${NOW_CATEGORY}`;
const REPORTS_GROUP = 'GROUP BY r.id, lv.label_id';

function toSummary(r: ReportRow): ReportSummary {
  const submitted = r.status === 'submitted';
  const total = Number(r.total_cents);
  const paid = Number(r.paid_cents);
  return {
    id: r.id,
    number: r.number,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    location: { id: r.location_id, name: r.location_name },
    label: ref(r.label_id, r.label_name),
    vendor: submitted
      ? ref(r.submitted_vendor_id, r.submitted_vendor_name)
      : ref(r.vendor_id, r.vendor_name) ?? ref(r.label_vendor_id, r.label_vendor_name),
    billDate: (submitted ? r.submitted_bill_date : r.bill_date) ?? r.latest ?? r.period_end,
    state: !submitted ? 'draft' : paid === 0 ? 'submitted' : paid < total ? 'part_paid' : 'paid',
    totalCents: total,
    paidCents: paid,
    outstandingCents: total - paid,
    lineCount: Number(r.line_count),
    changedCount: Number(r.changed),
    billStatus: r.bill_status,
  };
}

const groupKey = (p: Period, locationId: string, labelId: string | null): string => `${p.start}|${p.end}|${locationId}|${labelId ?? ''}`;

/** A change the database refused because of what someone else did first. */
function asCallerError(err: unknown): unknown {
  const e = err as { code?: string; constraint?: string };
  if (e.constraint === 'expense_report_locked') return new ExpenseError('That report is submitted: reopen it to change it', 'conflict');
  if (e.constraint === 'expense_report_sent') return new ExpenseError('Its bill is in QuickBooks: remove it there before reopening the report', 'conflict');
  if (e.constraint === 'expense_reports_one_draft') return new ExpenseError('There is already a draft for that period', 'conflict');
  return err;
}

const mustBeId = (id: string, what: string): void => {
  if (!isUuid(id)) throw new ExpenseError(`No such ${what}`, 'not_found');
};

export class ExpenseStore {
  constructor(
    private readonly pool: DbPool,
    private readonly timezone: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async change<T>(work: (db: DbPoolClient) => Promise<T>): Promise<T> {
    try {
      return await locked(this.pool, work);
    } catch (err) {
      throw asCallerError(err);
    }
  }

  // -- settings --------------------------------------------------------------------------------------------------

  private async settingsIn(db: DbPoolClient): Promise<ExpenseSettings> {
    // Until the owner chooses, reports are monthly and start with this month.
    await db.query(
      `INSERT INTO expense_settings (id, frequency, start_date) VALUES (1, 'monthly', $1) ON CONFLICT (id) DO NOTHING`,
      [periodOf(todayIn(this.timezone, this.now()), 'monthly').start],
    );
    const { rows } = await db.query<{ frequency: Frequency; start_date: string }>('SELECT frequency, start_date::text FROM expense_settings WHERE id = 1');
    return { frequency: rows[0]!.frequency, startDate: rows[0]!.start_date };
  }

  async saveSettings(input: { frequency?: unknown; startDate?: unknown }): Promise<void> {
    const { frequency, startDate } = input;
    if (!(FREQUENCIES as readonly unknown[]).includes(frequency)) throw new ExpenseError(`frequency must be one of ${FREQUENCIES.join(', ')}`);
    if (!isDay(startDate) || startDate < '2000-01-01') throw new ExpenseError('startDate must be a date, YYYY-MM-DD');
    await this.change(async db => {
      await db.query(
        `INSERT INTO expense_settings (id, frequency, start_date) VALUES (1, $1, $2)
         ON CONFLICT (id) DO UPDATE SET frequency = EXCLUDED.frequency, start_date = EXCLUDED.start_date`,
        [frequency, startDate],
      );
      await this.rebuild(db);
    });
  }

  // -- which categories are company expenses ---------------------------------------------------------------------

  async categories(): Promise<CategorySetting[]> {
    const { rows } = await this.pool.query<Record<string, string | null>>('SELECT * FROM expense_category_settings');
    return rows.map(r => ({
      categoryId: r['category_id']!,
      location: ref(r['location_id']!, r['location_name']!),
      qboClass: ref(r['class_id']!, r['class_name']!),
      expenseAccount: ref(r['account_id']!, r['account_name']!),
      taxCode: ref(r['tax_code_id']!, r['tax_code_name']!),
    }));
  }

  /** Marks a category as a company expense, and sets whichever QuickBooks choices are given (null clears one). */
  async saveCategory(categoryId: string, changes: Partial<Record<CategoryRefKey, Ref | null>>): Promise<void> {
    mustBeId(categoryId, 'category');
    await this.change(async db => {
      const found = await db.query('SELECT 1 FROM budget_categories WHERE id = $1', [categoryId]);
      if (!found.rowCount) throw new ExpenseError('No such category', 'not_found');
      await db.query('INSERT INTO expense_category_settings (category_id) VALUES ($1) ON CONFLICT (category_id) DO NOTHING', [categoryId]);
      for (const [key, column] of Object.entries(CATEGORY_REFS) as Array<[CategoryRefKey, string]>) {
        const value = changes[key];
        if (value === undefined) continue;
        await db.query(`UPDATE expense_category_settings SET ${column}_id = $2, ${column}_name = $3 WHERE category_id = $1`,
          [categoryId, value?.id ?? null, value?.name ?? null]);
      }
    });
  }

  async removeCategory(categoryId: string): Promise<void> {
    mustBeId(categoryId, 'category');
    await this.change(async db => {
      await db.query('DELETE FROM expense_category_settings WHERE category_id = $1', [categoryId]);
    });
  }

  async setLabelVendor(labelId: string, vendor: Ref | null): Promise<void> {
    mustBeId(labelId, 'label');
    await this.change(async db => {
      const found = await db.query('SELECT 1 FROM budget_labels WHERE id = $1 FOR SHARE', [labelId]);
      if (!found.rowCount) throw new ExpenseError('No such label', 'not_found');
      if (!vendor) await db.query('DELETE FROM expense_label_vendors WHERE label_id = $1', [labelId]);
      else {
        await db.query(
          `INSERT INTO expense_label_vendors (label_id, vendor_id, vendor_name) VALUES ($1, $2, $3)
           ON CONFLICT (label_id) DO UPDATE SET vendor_id = EXCLUDED.vendor_id, vendor_name = EXCLUDED.vendor_name`,
          [labelId, vendor.id, vendor.name],
        );
      }
    });
  }

  // -- building the drafts ---------------------------------------------------------------------------------------

  private async rebuild(db: DbPoolClient): Promise<void> {
    const { frequency, startDate } = await this.settingsIn(db);
    const { rows: candidates } = await db.query<Candidate>(
      // One candidate per transaction in a company-expense category, or per part of a split one that is (ADR-094).
      `SELECT t.id AS transaction_id, t.txn_date::text AS txn_date, t.account, t.payee, t.description, a.amount_cents,
              c.id AS category_id, c.name AS category_name, cs.location_id, cs.location_name,
              l.id AS label_id, l.name AS label_name, line.id AS line_id, line.not_before::text AS not_before, a.part_category_id
       FROM (SELECT *, CASE WHEN split_id IS NULL THEN NULL ELSE category_id END AS part_category_id FROM budget_allocations) a
       JOIN budget_transactions t ON t.id = a.transaction_id
       JOIN expense_category_settings cs ON cs.category_id = a.category_id AND cs.location_id IS NOT NULL
       JOIN budget_categories c ON c.id = a.category_id
       LEFT JOIN budget_account_labels al ON al.account = t.account
       LEFT JOIN budget_labels l ON l.id = al.label_id
       LEFT JOIN expense_report_lines line ON line.transaction_id = t.id AND line.part_category_id IS NOT DISTINCT FROM a.part_category_id
       LEFT JOIN expense_reports r ON r.id = line.report_id
       WHERE a.amount_cents <> 0 AND t.txn_date >= $1::date AND (r.status IS NULL OR r.status = 'draft')
         AND NOT EXISTS (SELECT 1 FROM expense_exclusions x WHERE x.transaction_id = t.id)
       ORDER BY t.txn_date, t.id, c.name`,
      [startDate],
    );

    // What no longer qualifies leaves its draft: a line no candidate is, such as a whole transaction since split.
    await db.query(
      `DELETE FROM expense_report_lines line USING expense_reports r
       WHERE r.id = line.report_id AND r.status = 'draft' AND NOT (line.id = ANY($1::uuid[]))`,
      [candidates.flatMap(c => (c.line_id ? [c.line_id] : []))],
    );

    const { rows: reports } = await db.query<{ id: string; period_start: string; period_end: string; location_id: string; label_id: string | null; status: string }>(
      'SELECT id, period_start::text, period_end::text, location_id, label_id, status FROM expense_reports',
    );
    const drafts = new Map<string, string>();
    const closed = new Set<string>();
    for (const r of reports) {
      const key = groupKey({ start: r.period_start, end: r.period_end }, r.location_id, r.label_id);
      if (r.status === 'draft') drafts.set(key, r.id);
      else closed.add(key);
    }

    const named = new Set<string>();
    for (const c of candidates) {
      // The period it was spent in (or was moved to); once that one is submitted, the next one still open.
      let period = periodOf(c.not_before && c.not_before > c.txn_date ? c.not_before : c.txn_date, frequency);
      while (closed.has(groupKey(period, c.location_id, c.label_id))) period = periodOf(addDays(period.end, 1), frequency);
      const key = groupKey(period, c.location_id, c.label_id);
      let reportId = drafts.get(key);
      if (!reportId) {
        const made = await db.query<{ id: string }>(
          `INSERT INTO expense_reports (period_start, period_end, location_id, location_name, label_id, label_name)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [period.start, period.end, c.location_id, c.location_name, c.label_id, c.label_name],
        );
        reportId = made.rows[0]!.id;
        drafts.set(key, reportId);
        named.add(reportId);
      } else if (!named.has(reportId)) {
        await db.query('UPDATE expense_reports SET location_name = $2, label_name = $3 WHERE id = $1', [reportId, c.location_name, c.label_name]);
        named.add(reportId);
      }
      const values = [reportId, c.txn_date, c.account, c.payee, c.description, -c.amount_cents, c.category_id, c.category_name];
      if (c.line_id) {
        await db.query(
          `UPDATE expense_report_lines SET report_id = $2, txn_date = $3, account = $4, payee = $5, description = $6,
             amount_cents = $7, category_id = $8, category_name = $9
           WHERE id = $1 AND (report_id, txn_date, account, payee, description, amount_cents, category_id, category_name)
             IS DISTINCT FROM ($2::uuid, $3::date, $4::text, $5::text, $6::text, $7::integer, $8::uuid, $9::text)`,
          [c.line_id, ...values],
        );
      } else {
        await db.query(
          `INSERT INTO expense_report_lines (report_id, txn_date, account, payee, description, amount_cents, category_id, category_name,
             transaction_id, part_category_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [...values, c.transaction_id, c.part_category_id],
        );
      }
    }

    await db.query(
      `DELETE FROM expense_reports r WHERE r.status = 'draft' AND NOT EXISTS (SELECT 1 FROM expense_report_lines line WHERE line.report_id = r.id)`,
    );
  }

  /** Brings the drafts up to date with the budget, then everything the Expense reports page shows. */
  async refresh(): Promise<ExpenseOverview> {
    const settings = await this.change(async db => {
      await this.rebuild(db);
      return this.settingsIn(db);
    });
    // By allocation, so a part of a split transaction counts; a transaction is counted once.
    const waiting = `FROM budget_allocations t
      JOIN expense_category_settings cs ON cs.category_id = t.category_id
      LEFT JOIN expense_report_lines line ON line.transaction_id = t.transaction_id
        AND line.part_category_id IS NOT DISTINCT FROM (CASE WHEN t.split_id IS NULL THEN NULL ELSE t.category_id END)
      LEFT JOIN expense_reports r ON r.id = line.report_id
      WHERE t.amount_cents <> 0 AND t.txn_date >= $1::date AND (r.status IS NULL OR r.status = 'draft')
        AND NOT EXISTS (SELECT 1 FROM expense_exclusions x WHERE x.transaction_id = t.transaction_id)`;
    const [reports, labels, noLocation, unlabelled, leftOff] = await Promise.all([
      this.pool.query<ReportRow>(`${REPORTS} ${REPORTS_GROUP} ORDER BY r.period_start DESC, r.number DESC`),
      this.pool.query<{ id: string; name: string; vendor_id: string | null; vendor_name: string | null }>(
        `SELECT l.id, l.name, v.vendor_id, v.vendor_name FROM budget_labels l
         LEFT JOIN expense_label_vendors v ON v.label_id = l.id ORDER BY lower(l.name), l.id`),
      this.pool.query<{ id: string; name: string; n: string }>(
        `SELECT c.id, c.name, (SELECT count(DISTINCT t.transaction_id) ${waiting} AND t.category_id = c.id)::text AS n
         FROM expense_category_settings s JOIN budget_categories c ON c.id = s.category_id
         WHERE s.location_id IS NULL ORDER BY lower(c.name)`, [settings.startDate]),
      this.pool.query<{ account: string; n: string }>(
        `SELECT t.account, count(DISTINCT t.transaction_id)::text AS n ${waiting} AND cs.location_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM budget_account_labels a WHERE a.account = t.account)
         GROUP BY t.account ORDER BY lower(t.account)`, [settings.startDate]),
      this.pool.query<{ transaction_id: string; date: string; account: string; payee: string; description: string; amount_cents: number }>(
        `SELECT x.transaction_id, t.txn_date::text AS date, t.account, t.payee, t.description, t.amount_cents
         FROM expense_exclusions x JOIN budget_transactions t ON t.id = x.transaction_id ORDER BY t.txn_date DESC, t.id`),
    ]);
    return {
      settings,
      reports: reports.rows.map(toSummary),
      labels: labels.rows.map(l => ({ id: l.id, name: l.name, vendor: ref(l.vendor_id, l.vendor_name) })),
      attention: {
        noLocation: noLocation.rows.map(r => ({ categoryId: r.id, name: r.name, transactions: Number(r.n) })),
        unlabelled: unlabelled.rows.map(r => ({ account: r.account, transactions: Number(r.n) })),
      },
      leftOff: leftOff.rows.map(r => ({
        transactionId: r.transaction_id, date: r.date, account: r.account, payee: r.payee || r.description, amountCents: -r.amount_cents,
      })),
    };
  }

  // -- one report ------------------------------------------------------------------------------------------------

  private async summaryIn(db: DbPool | DbPoolClient, id: string): Promise<{ row: ReportRow; summary: ReportSummary }> {
    mustBeId(id, 'report');
    const { rows } = await db.query<ReportRow>(`${REPORTS} WHERE r.id = $1 ${REPORTS_GROUP}`, [id]);
    const row = rows[0];
    if (!row) throw new ExpenseError('No such report', 'not_found');
    return { row, summary: toSummary(row) };
  }

  private async linesIn(db: DbPool | DbPoolClient, id: string): Promise<ReportLine[]> {
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT line.id, line.transaction_id, line.txn_date::text AS date, line.account, line.payee, line.description, line.amount_cents,
              line.category_name, line.memo, line.receipt_kept, line.not_before, line.submitted_refs, r.status,
              line.account_id, line.account_name, line.tax_code_id, line.tax_code_name, line.class_id, line.class_name,
              own.account_id AS d_account_id, own.account_name AS d_account_name, own.tax_code_id AS d_tax_code_id,
              own.tax_code_name AS d_tax_code_name, own.class_id AS d_class_id, own.class_name AS d_class_name,
              ${NOW_CATEGORY} IS DISTINCT FROM line.category_id AS moved_category, ${PART_CHANGED} AS part_changed,
              line.part_category_id IS NOT NULL AS split_part,
              cs.category_id IS NULL AS not_company, cs.location_id IS DISTINCT FROM r.location_id AS moved_location
       FROM expense_report_lines line
       JOIN expense_reports r ON r.id = line.report_id
       JOIN budget_transactions t ON t.id = line.transaction_id
       ${LINE_PART}
       LEFT JOIN expense_category_settings cs ON cs.category_id = ${NOW_CATEGORY}
       LEFT JOIN expense_category_settings own ON own.category_id = line.category_id
       WHERE line.report_id = $1 ORDER BY line.txn_date, line.id`,
      [id],
    );
    return rows.map(r => {
      const submitted = r['status'] === 'submitted';
      const fixed = (r['submitted_refs'] ?? {}) as Partial<Record<LineRefKey, Ref>>;
      const refs = {} as Record<LineRefKey, Ref | null>;
      const own = {} as Record<LineRefKey, boolean>;
      for (const [key, column] of Object.entries(LINE_REFS) as Array<[LineRefKey, string]>) {
        const chosen = ref(r[`${column}_id`] as string | null, r[`${column}_name`] as string | null);
        const inherited = ref(r[`d_${column}_id`] as string | null, r[`d_${column}_name`] as string | null);
        refs[key] = submitted ? fixed[key] ?? null : chosen ?? inherited;
        own[key] = chosen !== null;
      }
      const changes: string[] = [];
      if (submitted) {
        if (r['split_part'] && (r['moved_category'] || r['part_changed'])) changes.push('Its split changed');
        else if (r['moved_category']) changes.push('Its budget category changed');
        if (r['not_company']) changes.push('No longer a company expense');
        else if (r['moved_location']) changes.push('Its location changed');
      }
      return {
        id: r['id'] as string,
        transactionId: r['transaction_id'] as string,
        date: r['date'] as string,
        account: r['account'] as string,
        payee: r['payee'] as string,
        description: r['description'] as string,
        amountCents: r['amount_cents'] as number,
        categoryName: r['category_name'] as string,
        splitPart: r['split_part'] as boolean,
        ...refs,
        own,
        memo: r['memo'] as string,
        receiptKept: r['receipt_kept'] as boolean,
        moved: r['not_before'] !== null,
        changes,
      };
    });
  }

  /** One report. A caller already in a transaction passes its connection, so that no other is needed meanwhile. */
  async report(id: string, db: DbPool | DbPoolClient = this.pool): Promise<ReportDetail> {
    const { row, summary } = await this.summaryIn(db, id);
    const lines = await this.linesIn(db, id);
    const bill = await db.query<SendRow>(`SELECT ${sendColumns('s')} FROM expense_sends s WHERE s.report_id = $1`, [id]);
    const payments = await db.query<SendRow & {
      id: string; amount_cents: string; paid_on: string; note: string; batch_id: string | null; row_id: string | null;
      account: string | null; description: string | null; bank_cents: string | null; booked_note: string | null;
    }>(
      `SELECT p.id, p.amount_cents::text, p.paid_on::text, p.note, b.batch_id, b.row_id, b.account, b.description,
              b.amount_cents::text AS bank_cents, b.booked_note, ${sendColumns('s')}
       FROM expense_payments p LEFT JOIN expense_bank_payments b ON b.id = p.bank_payment_id
       LEFT JOIN expense_sends s ON s.id = p.send_id
       WHERE p.report_id = $1 ORDER BY p.paid_on, p.created_at, p.id`, [id]);
    return {
      ...summary,
      ownVendor: row.status === 'draft' && row.vendor_id !== null,
      ownBillDate: row.status === 'draft' && row.bill_date !== null,
      lines,
      bill: bill.rows[0] ? toSend(bill.rows[0]) : null,
      payments: payments.rows.map(p => ({
        send: toSend(p),
        id: p.id,
        amountCents: Number(p.amount_cents),
        paidOn: p.paid_on,
        note: p.note,
        bank: p.batch_id === null ? null : {
          batchId: p.batch_id, rowId: p.row_id!, account: p.account!, description: p.description!,
          amountCents: Number(p.bank_cents), bookedNote: p.booked_note,
        },
      })),
    };
  }

  /** The report, which must still be a draft. */
  private async draftIn(db: DbPoolClient, id: string): Promise<ReportRow> {
    const { row } = await this.summaryIn(db, id);
    if (row.status !== 'draft') throw new ExpenseError('That report is submitted: reopen it to change it', 'conflict');
    return row;
  }

  /** A draft's own payee and bill date; null goes back to the label's payee and the latest expense date. */
  async updateReport(id: string, changes: { vendor?: Ref | null; billDate?: unknown }): Promise<void> {
    const { vendor, billDate } = changes;
    if (billDate !== undefined && billDate !== null && !isDay(billDate)) throw new ExpenseError('billDate must be a date, YYYY-MM-DD, or null');
    await this.change(async db => {
      await this.draftIn(db, id);
      if (vendor !== undefined) {
        await db.query('UPDATE expense_reports SET vendor_id = $2, vendor_name = $3 WHERE id = $1', [id, vendor?.id ?? null, vendor?.name ?? null]);
      }
      if (billDate !== undefined) await db.query('UPDATE expense_reports SET bill_date = $2 WHERE id = $1', [id, billDate]);
    });
  }

  private async lineIn(db: DbPoolClient, reportId: string, lineId: string): Promise<{ transactionId: string }> {
    mustBeId(lineId, 'line');
    const { rows } = await db.query<{ transaction_id: string }>(
      'SELECT transaction_id FROM expense_report_lines WHERE id = $1 AND report_id = $2', [lineId, reportId]);
    if (!rows[0]) throw new ExpenseError('That line is no longer on this report', 'not_found');
    return { transactionId: rows[0].transaction_id };
  }

  /** The receipt tick can be changed at any time; everything else only on a draft. */
  async updateLine(reportId: string, lineId: string, changes: Partial<Record<LineRefKey, Ref | null>> & { memo?: unknown; receiptKept?: unknown }): Promise<void> {
    const { memo, receiptKept } = changes;
    if (receiptKept !== undefined && typeof receiptKept !== 'boolean') throw new ExpenseError('receiptKept must be true or false');
    if (memo !== undefined && (typeof memo !== 'string' || memo.length > MAX_MEMO)) throw new ExpenseError(`A memo is text of at most ${MAX_MEMO} characters`);
    const refs = (Object.entries(LINE_REFS) as Array<[LineRefKey, string]>).filter(([key]) => changes[key] !== undefined);
    await this.change(async db => {
      await this.summaryIn(db, reportId);
      await this.lineIn(db, reportId, lineId);
      if (refs.length > 0 || memo !== undefined) await this.draftIn(db, reportId);
      for (const [key, column] of refs) {
        await db.query(`UPDATE expense_report_lines SET ${column}_id = $2, ${column}_name = $3 WHERE id = $1`,
          [lineId, changes[key]?.id ?? null, changes[key]?.name ?? null]);
      }
      if (memo !== undefined) {
        await db.query('UPDATE expense_report_lines SET memo = $2 WHERE id = $1', [lineId, memo.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()]);
      }
      if (receiptKept !== undefined) await db.query('UPDATE expense_report_lines SET receipt_kept = $2 WHERE id = $1', [lineId, receiptKept]);
    });
  }

  /** Takes a transaction off for good, until it is restored. */
  async leaveOff(reportId: string, lineId: string): Promise<void> {
    await this.change(async db => {
      await this.draftIn(db, reportId);
      const { transactionId } = await this.lineIn(db, reportId, lineId);
      await db.query('DELETE FROM expense_report_lines WHERE id = $1', [lineId]);
      await db.query('INSERT INTO expense_exclusions (transaction_id) VALUES ($1) ON CONFLICT DO NOTHING', [transactionId]);
      await this.rebuild(db);
    });
  }

  async restore(transactionId: string): Promise<void> {
    mustBeId(transactionId, 'transaction');
    await this.change(async db => {
      const done = await db.query('DELETE FROM expense_exclusions WHERE transaction_id = $1', [transactionId]);
      if (!done.rowCount) throw new ExpenseError('That expense was not left off', 'not_found');
      await this.rebuild(db);
    });
  }

  /** Moves a line to the report after this one, or ('back') to the earliest one still open. */
  async moveLine(reportId: string, lineId: string, to: unknown): Promise<void> {
    if (to !== 'next' && to !== 'back') throw new ExpenseError('to must be next or back');
    await this.change(async db => {
      const report = await this.draftIn(db, reportId);
      await this.lineIn(db, reportId, lineId);
      await db.query('UPDATE expense_report_lines SET not_before = $2 WHERE id = $1', [lineId, to === 'next' ? addDays(report.period_end, 1) : null]);
      await this.rebuild(db);
    });
  }

  /** Fixes a draft as it stands. `lineIds` is what the owner saw: a draft that has changed since is not submitted. */
  async submit(id: string, lineIds: unknown): Promise<void> {
    if (!Array.isArray(lineIds) || !lineIds.every(v => typeof v === 'string')) throw new ExpenseError('lineIds must list the lines being submitted');
    await this.change(async db => {
      await this.rebuild(db);
      const row = await this.draftIn(db, id);
      const summary = toSummary(row);
      const lines = await this.linesIn(db, id);
      const seen = new Set(lineIds as string[]);
      if (lines.length !== seen.size || !lines.every(l => seen.has(l.id))) {
        throw new ExpenseError('This draft changed since you opened it: check it and submit again', 'conflict');
      }
      if (!summary.vendor) throw new ExpenseError('Choose who is paid before submitting');
      if (summary.totalCents <= 0) throw new ExpenseError('A report needs a total above zero: move or leave off lines');
      for (const [key, what] of Object.entries(LINE_REF_LABELS) as Array<[LineRefKey, string]>) {
        const missing = lines.filter(l => !l[key]).length;
        if (missing) throw new ExpenseError(`${missing} line${missing === 1 ? ' needs' : 's need'} ${what}`);
      }
      for (const l of lines) {
        await db.query('UPDATE expense_report_lines SET submitted_refs = $2::jsonb WHERE id = $1',
          [l.id, JSON.stringify({ expenseAccount: l.expenseAccount, taxCode: l.taxCode, qboClass: l.qboClass })]);
      }
      await db.query(
        `UPDATE expense_reports SET status = 'submitted', submitted_vendor_id = $2, submitted_vendor_name = $3,
           submitted_bill_date = $4, submitted_at = now() WHERE id = $1`,
        [id, summary.vendor.id, summary.vendor.name, summary.billDate],
      );
    });
  }

  /** Back to a draft, while nothing has been paid. */
  async reopen(id: string): Promise<void> {
    await this.change(async db => {
      const { summary } = await this.summaryIn(db, id);
      if (summary.state === 'draft') throw new ExpenseError('That report is already a draft', 'conflict');
      if (summary.paidCents > 0) throw new ExpenseError('Remove its payments before reopening a report', 'conflict');
      await db.query(
        `UPDATE expense_reports SET status = 'draft', submitted_vendor_id = NULL, submitted_vendor_name = NULL,
           submitted_bill_date = NULL, submitted_at = NULL WHERE id = $1`, [id]);
      await db.query('UPDATE expense_report_lines SET submitted_refs = NULL WHERE report_id = $1', [id]);
      await this.rebuild(db);
    });
  }
}
