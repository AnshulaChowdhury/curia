// The Categorize tab: transactions that still need a category, or a guess approved. The owner can ask the AI to suggest
// categories; nothing it suggests is settled until approved here.

import { useCallback, useEffect, useRef, useState } from 'react';
import { BudgetShell, BudgetGate } from './BudgetShell.js';
import { ReconcileSection } from './ReconcilePanel.js';
import { budgetClient, type BudgetLoad, type ReviewData } from './budget-data.js';
import { approvalNotice, currentMonth, isMonth, suggestNotice, type Approval } from './budget-utils.js';

export type CategorizeClient = Pick<typeof budgetClient, 'loadReview' | 'approve' | 'suggest'>;

/** The month a link named, or this month. */
export function monthFromSearch(search: string): string {
  const month = new URLSearchParams(search).get('month') ?? '';
  return isMonth(month) ? month : currentMonth();
}

export function Categorize({ search, client = budgetClient }: { search: string; client?: CategorizeClient }) {
  const [month, setMonth] = useState(() => monthFromSearch(search));
  // Everything waiting is shown, unless a link asked about one month.
  const [allMonths, setAllMonths] = useState(() => !isMonth(new URLSearchParams(search).get('month') ?? ''));
  const [load, setLoad] = useState<BudgetLoad<ReviewData> | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const wanted = useRef({ month, allMonths });
  wanted.current = { month, allMonths };
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadReview(wanted.current.month, wanted.current.allMonths);
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { setError(null); setNotice(null); void refresh(); }, [month, allMonths, refresh]);

  async function approve(items: Approval[]) {
    setBusy(true); setError(null); setNotice(null);
    try {
      setNotice(approvalNotice(await client.approve(items)));
      await refresh();
    } catch (err) {
      console.error('budget categorise failed', err);
      setError('Could not save that category.');
    }
    setBusy(false);
  }

  async function suggest() {
    setSuggesting(true); setError(null); setNotice(null);
    try {
      const result = await client.suggest();
      if (result.failed && result.suggested === 0) setError('The AI could not make suggestions just now. Try again.');
      else setNotice(suggestNotice(result));
      await refresh();
    } catch (err) {
      console.error('budget suggestions failed', err);
      setError(err instanceof Error ? err.message : 'The AI could not make suggestions just now.');
    }
    setSuggesting(false);
  }

  const data = load?.state === 'ok' ? load.data : null;
  return (
    <>
      <BudgetGate load={load} />
      {data && (
        <ReconcileSection month={month} allMonths={allMonths} busy={busy || suggesting} suggesting={suggesting} error={error} notice={notice}
          data={data.month === month && data.allMonths === allMonths ? data : null} onMonth={setMonth} onAllMonths={setAllMonths}
          onSuggest={() => void suggest()} onApprove={items => void approve(items)}
          onCategorise={(id, categoryId, remember) => void approve([{ id, categoryId, remember }])} />
      )}
    </>
  );
}

export default function BudgetCategorizePage() {
  return (
    <BudgetShell active="/budget/categorize" wide>
      <Categorize search={window.location.search} />
    </BudgetShell>
  );
}
