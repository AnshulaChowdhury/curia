// qbo-lists.ts — the QuickBooks lists an expense report is filled in from: locations, classes, expense accounts, tax
// codes and vendors. Read-only, through Curia's one QuickBooks connection. A choice is accepted only if it is in the
// live list, and its name is stored with it, so reports still read properly when QuickBooks is unreachable.

import type { Logger } from '../logger.js';
import type { QboQueryPort } from '../books/qbo-balances.js';
import { queryAll } from '../books/qbo-lines.js';
import { QboAuthError } from '../quickbooks/qbo-connection.js';
import { ExpenseError } from './common.js';
import type { Ref } from './expense-store.js';

export const LIST_KINDS = ['locations', 'classes', 'expenseAccounts', 'taxCodes', 'vendors'] as const;
export type ListKind = (typeof LIST_KINDS)[number];

export type QboLists = { connected: boolean; message: string | null } & Record<ListKind, Ref[]>;

/** QuickBooks calls a location a "Department". */
const ENTITY: Record<ListKind, string> = { locations: 'Department', classes: 'Class', expenseAccounts: 'Account', taxCodes: 'TaxCode', vendors: 'Vendor' };
/** Money and balance accounts, which an expense is never booked to. */
const NOT_SPENDING = new Set(['Bank', 'Credit Card', 'Accounts Payable', 'Accounts Receivable']);
const FRESH_MS = 60_000;

interface Entry { Id?: string; Name?: string; FullyQualifiedName?: string; DisplayName?: string; Active?: boolean; AccountType?: string }

const empty = (message: string): QboLists =>
  ({ connected: false, message, locations: [], classes: [], expenseAccounts: [], taxCodes: [], vendors: [] });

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
      const found = await Promise.all(LIST_KINDS.map(async kind => [kind, await this.read(kind)] as const));
      const lists = { connected: true, message: null, ...Object.fromEntries(found) } as QboLists;
      this.cached = { at: this.now(), lists };
      return lists;
    } catch (err) {
      if (err instanceof QboAuthError) return empty(err.message);
      this.logger.warn({ err }, 'expenses: could not read the QuickBooks lists');
      return empty('QuickBooks could not be read just now. Try again.');
    }
  }

  private async read(kind: ListKind): Promise<Ref[]> {
    const rows = await queryAll<Entry>(this.qbo, ENTITY[kind]);
    return rows
      .filter(r => r.Id && r.Active !== false && !(kind === 'expenseAccounts' && NOT_SPENDING.has(r.AccountType ?? '')))
      .map(r => ({ id: r.Id!, name: (r.DisplayName ?? r.FullyQualifiedName ?? r.Name ?? r.Id!).slice(0, 200) }))
      .sort((a, b) => a.name.localeCompare(b.name));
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
