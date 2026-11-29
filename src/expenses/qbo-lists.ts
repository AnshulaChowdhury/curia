// qbo-lists.ts — the QuickBooks lists an expense report is filled in from: locations, classes, expense accounts, tax
// codes and vendors, and the bank and card accounts a repayment can come from. Read-only, through Curia's one QuickBooks connection. A choice is accepted only if it is in the
// live list, and its name is stored with it, so reports still read properly when QuickBooks is unreachable.

import type { Logger } from '../logger.js';
import type { QboQueryPort } from '../books/qbo-balances.js';
import { queryAll } from '../books/qbo-lines.js';
import { QboAuthError } from '../quickbooks/qbo-connection.js';
import { ExpenseError } from './common.js';
import type { Ref } from './expense-store.js';

export const LIST_KINDS = ['locations', 'classes', 'expenseAccounts', 'taxCodes', 'vendors'] as const;
export type ListKind = (typeof LIST_KINDS)[number];

/** A bank or credit card account money is paid from. */
export type PaymentAccount = Ref & { card: boolean };

export type QboLists = { connected: boolean; message: string | null; paymentAccounts: PaymentAccount[] } & Record<ListKind, Ref[]>;

/** QuickBooks calls a location a "Department". */
const ENTITY: Record<ListKind, string> = { locations: 'Department', classes: 'Class', expenseAccounts: 'Account', taxCodes: 'TaxCode', vendors: 'Vendor' };
/** Money and balance accounts, which an expense is never booked to. */
const NOT_SPENDING = new Set(['Bank', 'Credit Card', 'Accounts Payable', 'Accounts Receivable']);
const FRESH_MS = 60_000;

interface Entry { Id?: string; Name?: string; FullyQualifiedName?: string; DisplayName?: string; Active?: boolean; AccountType?: string }

const empty = (message: string): QboLists =>
  ({ connected: false, message, locations: [], classes: [], expenseAccounts: [], taxCodes: [], vendors: [], paymentAccounts: [] });

const named = (r: Entry): Ref => ({ id: r.Id!, name: (r.DisplayName ?? r.FullyQualifiedName ?? r.Name ?? r.Id!).slice(0, 200) });
const byName = (a: Ref, b: Ref): number => a.name.localeCompare(b.name);

export class ExpenseQboLists {
  private cached: { at: number; lists: QboLists } | null = null;

  constructor(
    private readonly qbo: QboQueryPort,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** All the lists, kept for a minute. When QuickBooks cannot be read they are empty and `message` says why. */
  async lists(): Promise<QboLists> {
    if (this.cached && this.now() - this.cached.at < FRESH_MS) return this.cached.lists;
    try {
      const found = await Promise.all(LIST_KINDS.map(async kind => [kind, await this.read(ENTITY[kind])] as const));
      const rows = Object.fromEntries(found) as Record<ListKind, Entry[]>;
      const lists = {
        connected: true,
        message: null,
        ...Object.fromEntries(LIST_KINDS.map(kind => [kind, rows[kind]
          .filter(r => !(kind === 'expenseAccounts' && NOT_SPENDING.has(r.AccountType ?? '')))
          .map(named).sort(byName)])),
        paymentAccounts: rows.expenseAccounts
          .filter(r => r.AccountType === 'Bank' || r.AccountType === 'Credit Card')
          .map(r => ({ ...named(r), card: r.AccountType === 'Credit Card' })).sort(byName),
      } as QboLists;
      this.cached = { at: this.now(), lists };
      return lists;
    } catch (err) {
      if (err instanceof QboAuthError) return empty(err.message);
      this.logger.warn({ err }, 'expenses: could not read the QuickBooks lists');
      return empty('QuickBooks could not be read just now. Try again.');
    }
  }

  /** The active entries of one kind. */
  private async read(entity: string): Promise<Entry[]> {
    return (await queryAll<Entry>(this.qbo, entity)).filter(r => r.Id && r.Active !== false);
  }

  /** The choice with this id, from the live list; null clears a choice, and undefined leaves it as it is. */
  async pick(kind: ListKind, id: unknown): Promise<Ref | null | undefined> {
    if (id === undefined || id === null) return id;
    if (typeof id !== 'string' || !id || id.length > 50) throw new ExpenseError('Choose a value from the list');
    const lists = await this.lists();
    if (!lists.connected) throw new ExpenseError(`QuickBooks is needed to choose this: ${lists.message}`, 'conflict');
    const found = lists[kind].find(r => r.id === id);
    if (!found) throw new ExpenseError('That is no longer in QuickBooks: reload and choose again');
    return found;
  }
}
