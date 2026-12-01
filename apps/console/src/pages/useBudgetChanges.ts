// Saving changes to the budget, shared by the Budgets and Categories pages: edits are saved one after another, and
// what happened is said in one place.

import { useRef, useState } from 'react';
import { budgetClient } from './budget-data.js';
import type { BudgetCategory } from './budget-utils.js';

export type RetireClient = Pick<typeof budgetClient, 'archiveCategory' | 'deleteCategory'>;

export function useBudgetChanges(refresh: () => Promise<void>, client: RetireClient = budgetClient) {
  const [message, setMessage] = useState<string | null>(null);
  /** Edits not yet saved. */
  const [saving, setSaving] = useState(0);
  // Edits are saved one after another, in the order made.
  const queue = useRef<Promise<void>>(Promise.resolve());

  /** Runs a change after those made before it. */
  function inTurn(job: () => Promise<void>) {
    setSaving(n => n + 1);
    queue.current = queue.current.then(async () => {
      await job();
      setSaving(n => n - 1);
    });
  }

  /** Saves one edit in turn, then shows what the server now holds. */
  function save(what: string, change: () => Promise<void>) {
    inTurn(async () => {
      try {
        await change();
        setMessage(null);
      } catch (err) {
        console.error(`budget ${what} failed`, err);
        setMessage(`Could not save ${what}. ${err instanceof Error ? err.message : ''}`);
      }
      await refresh();
    });
  }

  /** A category with transactions is archived (they keep it); an empty one is deleted. The page reads again after. */
  async function retire(c: BudgetCategory) {
    const used = c.transactionCount > 0;
    try {
      if (used) await client.archiveCategory(c.id);
      else await client.deleteCategory(c.id);
      setMessage(used ? `Archived ${c.name}. Its transactions keep it.` : `Deleted ${c.name}.`);
    } catch (err) {
      console.error('budget retire failed', err);
      setMessage(`Could not ${used ? 'archive' : 'delete'} the category. ${err instanceof Error ? err.message : ''}`);
    }
  }

  return { message, setMessage, saving: saving > 0, inTurn, save, retire };
}
