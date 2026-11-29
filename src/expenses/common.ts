// common.ts — what the expense report stores and the books batch store share: the error a caller can be told about, and
// the one lock every write takes.

import type { DbPool, DbPoolClient } from '../db/connection.js';

/** Something to confirm before going ahead. */
export interface ExpenseWarning {
  kind: string;
  message: string;
}

/** Something to confirm before a payment is recorded. */
export interface PaymentWarning extends ExpenseWarning {
  kind: 'already_booked' | 'offered_to_agent' | 'duplicate';
}

export class ExpenseError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not_found' | 'conflict' = 'invalid',
    /** Set when the caller may go ahead by confirming these. */
    readonly warnings?: ExpenseWarning[],
  ) {
    super(message);
  }
}

/**
 * Runs one change in a transaction holding the expense lock. Every write to expense reports, and every change to which
 * bank rows may be approved or posted, goes through here, so none of them can interleave: one owner, short writes.
 * Each statement after the lock sees what the previous holder committed.
 */
export async function locked<T>(pool: DbPool, work: (db: DbPoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('books_expenses'))`);
    const out = await work(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
