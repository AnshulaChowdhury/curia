// bank-phones.ts — the phone numbers Plaid's window is prefilled with, so that each person connecting banks sees their
// own. Numbers are stored only in the encrypted vault; they are shown by their last four digits, sent to Plaid and
// nowhere else, and no agent capability reaches them (ADR-063).
//
// The vault entry's name deliberately does not call it a secret: remembered secrets are removed from everything Curia
// records and shows (ADR-070), and the same number may be how a channel reaches its owner.

import type { DbPool } from '../db/connection.js';
import { BudgetError } from './budget-store.js';

export interface BankPhone { id: string; name: string; lastFour: string }
/** Who Plaid is told is connecting: an id that names nobody, and the number to prefill when one was chosen. */
export interface LinkIdentity { userId: string; phone?: string }

interface Secrets { get(name: string): Promise<string | null>; set(name: string, value: string): Promise<void>; delete(name: string): Promise<void> }

export const MAX_BANK_PHONES = 6;
const KEY = (id: string) => `plaid_phone_${id}`;

/** A Canadian or US number in the form Plaid takes (+1 and ten digits), or null. */
export function toNorthAmericanNumber(input: string): string | null {
  const text = input.trim();
  if (!/^\+?[\d\s().-]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : text.startsWith('+') ? '' : digits;
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(national) ? `+1${national}` : null;
}

export class BankPhones {
  constructor(private readonly pool: DbPool, private readonly secrets: Secrets) {}

  async list(): Promise<BankPhone[]> {
    const { rows } = await this.pool.query<{ id: string; name: string }>('SELECT id, name FROM budget_bank_phones ORDER BY created_at, id');
    const found = await Promise.all(rows.map(async r => ({ ...r, number: await this.secrets.get(KEY(r.id)) })));
    return found.flatMap(r => (r.number ? [{ id: r.id, name: r.name, lastFour: r.number.slice(-4) }] : []));
  }

  /** Saves a person's number. A name already there gets the new number, and keeps its connections. */
  async save(name: string, number: string): Promise<BankPhone> {
    const who = name.trim();
    if (who.length < 1 || who.length > 40) throw new BudgetError('Give a name of 1 to 40 characters');
    const phone = toNorthAmericanNumber(number);
    if (!phone) throw new BudgetError('Enter a 10-digit Canadian or US phone number');
    const existing = (await this.pool.query<{ id: string }>('SELECT id FROM budget_bank_phones WHERE lower(name) = lower($1)', [who])).rows[0];
    if (!existing) {
      const { rows } = await this.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM budget_bank_phones');
      if (Number(rows[0]!.n) >= MAX_BANK_PHONES) throw new BudgetError(`No more than ${MAX_BANK_PHONES} numbers can be saved`);
    }
    const { rows } = await this.pool.query<{ id: string; name: string }>(
      `INSERT INTO budget_bank_phones (name) VALUES ($1)
       ON CONFLICT (lower(name)) DO UPDATE SET name = EXCLUDED.name RETURNING id, name`, [who]);
    const row = rows[0]!;
    try {
      await this.secrets.set(KEY(row.id), phone);
    } catch (err) {
      // A new name with no number behind it would be left in the table for nothing.
      if (!existing) await this.pool.query('DELETE FROM budget_bank_phones WHERE id = $1', [row.id]);
      throw err;
    }
    return { ...row, lastFour: phone.slice(-4) };
  }

  /** Deletes a number. Connections made with it stay; logging in to them again sends no number. */
  async remove(id: string): Promise<boolean> {
    await this.secrets.delete(KEY(id));
    return ((await this.pool.query('DELETE FROM budget_bank_phones WHERE id = $1', [id])).rowCount ?? 0) > 0;
  }

  /** The identity for a saved number; null when it, or its number, is gone. */
  async identity(id: string): Promise<(LinkIdentity & { phone: string }) | null> {
    const found = (await this.pool.query('SELECT 1 FROM budget_bank_phones WHERE id = $1', [id])).rows.length > 0;
    const phone = found ? await this.secrets.get(KEY(id)) : null;
    return phone ? { userId: `budget-${id}`, phone } : null;
  }
}
