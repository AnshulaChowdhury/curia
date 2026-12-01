// The accounts that count towards a savings category, set on the Categories page. Account names are bank or owner text and
// are rendered as text only.

import { Fragment, useCallback, useEffect, useState } from 'react';
import { budgetClient } from './budget-data.js';
import type { SavingsAccount } from './budget-utils.js';

export type SavingsClient = Pick<typeof budgetClient, 'savingsAccounts' | 'setSavingsAccount'>;

export interface SavingsAccounts {
  /** Null until read, and when they could not be. */
  accounts: SavingsAccount[] | null;
  error: string | null;
  set: (account: string, categoryId: string | null, insideOnly: boolean) => void;
}

/** `save` is the page's queue for changes, which reports a failure itself. */
export function useSavingsAccounts(save: (what: string, change: () => Promise<void>) => void, client: SavingsClient = budgetClient): SavingsAccounts {
  const [accounts, setAccounts] = useState<SavingsAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(async () => {
    try {
      setAccounts(await client.savingsAccounts());
      setError(null);
    } catch (err) {
      console.error('budget savings accounts failed to load', err);
      setError('Could not read which accounts count as savings.');
    }
  }, [client]);
  useEffect(() => { void read(); }, [read]);
  const set = (account: string, categoryId: string | null, insideOnly: boolean) => {
    // Shown at once; read again afterwards, so that a refused change goes back to what is stored.
    setAccounts(all => all?.map(a => (a.account === account ? { account, categoryId, insideOnly } : a)) ?? null);
    save('that savings account', async () => {
      try {
        await client.setSavingsAccount(account, categoryId, insideOnly);
      } finally {
        await read();
      }
    });
  };
  return { accounts, error, set };
}

/** The row under a savings category: the accounts counting towards it, and adding one. */
export function SavingsRow({ savings, categoryId, name, columns }: { savings: SavingsAccounts; categoryId: string; name: string; columns: number }) {
  if (!savings.accounts) return <Fragment />;
  const mine = savings.accounts.filter(a => a.categoryId === categoryId);
  const free = savings.accounts.filter(a => a.categoryId === null);
  return (
    <tr className="exp-choices-row">
      <td colSpan={columns}>
        <div className="bud-savings">
          <span className="bud-hint">Accounts that count towards this: transfers into them are saved.</span>
          {mine.map(a => (
            <div key={a.account} className="bud-savings-account">
              <b>{a.account}</b>
              <label className="bud-check">
                <input type="checkbox" checked={a.insideOnly} aria-label={`Other activity in ${a.account} isn’t spending or income`}
                  onChange={e => savings.set(a.account, categoryId, e.target.checked)} />
                <span>Other activity isn’t spending or income</span>
              </label>
              <button type="button" className="btn btn-secondary btn-sm" aria-label={`Stop counting ${a.account} towards ${name}`}
                onClick={() => savings.set(a.account, null, false)}>Remove</button>
            </div>
          ))}
          {free.length > 0 && (
            <select className="bud-input bud-savings-add" aria-label={`Add an account to ${name}`} value=""
              onChange={e => { if (e.target.value) savings.set(e.target.value, categoryId, false); }}>
              <option value="">Add an account…</option>
              {free.map(a => <option key={a.account} value={a.account}>{a.account}</option>)}
            </select>
          )}
          {mine.length === 0 && free.length === 0 && <span className="bud-hint">There is no account left to add.</span>}
        </div>
      </td>
    </tr>
  );
}
