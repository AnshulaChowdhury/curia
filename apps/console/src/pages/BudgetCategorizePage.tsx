// The Categorize tab: transactions that still need a category, or a guess approved. The owner can ask the AI to suggest
// categories; nothing it suggests is settled until approved here. Transfers between the owner's accounts are labelled
// here too, from suggestions or by hand, and a transaction can be split across categories.

import { useCallback, useEffect, useRef, useState } from 'react';
import { BudgetShell, BudgetGate } from './BudgetShell.js';
import { ReconcileSection, type Splits, type Transfers } from './ReconcilePanel.js';
import { budgetClient, type BudgetLoad, type ReviewData } from './budget-data.js';
import { approvalNotice, currentMonth, isMonth, suggestNotice, type Approval } from './budget-utils.js';

export type CategorizeClient = Pick<typeof budgetClient, 'loadReview' | 'approve' | 'suggest'>
  & Partial<Pick<typeof budgetClient, 'transferMatches' | 'labelTransfer' | 'removeTransfer' | 'confirmTransfers' | 'split' | 'unsplit'>>;

/** The month a link named, or this month. */
export function monthFromSearch(search: string): string {
  const month = new URLSearchParams(search).get('month') ?? '';
  return isMonth(month) ? month : currentMonth();
}

export function Categorize({ search, client = budgetClient }: { search: string; client?: CategorizeClient }) {
  const [month, setMonth] = useState(() => monthFromSearch(search));
  // Everything waiting is shown, unless a link asked about one month.
  const [allMonths, setAllMonths] = useState(() => !isMonth(new URLSearchParams(search).get('month') ?? ''));
  const [everything, setEverything] = useState(false);
  const [load, setLoad] = useState<BudgetLoad<ReviewData> | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const wanted = useRef({ month, allMonths, everything });
  wanted.current = { month, allMonths, everything };
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const { month: m, allMonths: all, everything: settled } = wanted.current;
    const result = await (settled ? client.loadReview(m, all, true) : client.loadReview(m, all));
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { setError(null); setNotice(null); void refresh(); }, [month, allMonths, everything, refresh]);

  /** One change to transfer labels or splits; the server's reason is shown when it refuses. */
  async function change(save: () => Promise<unknown>, what: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await save();
    } catch (err) {
      console.error(`budget ${what} failed`, err);
      setError(err instanceof Error ? err.message : `Could not save that ${what}.`);
    }
    // Read again either way: a refusal can mean the list is out of date.
    await refresh();
    setBusy(false);
  }
  const loadMatches = useCallback((id: string, account: string) => client.transferMatches!(id, account), [client]);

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
  const current = data && data.month === month && data.allMonths === allMonths && (data.everything ?? false) === everything ? data : null;
  const transfers: Transfers | undefined = current?.transfers && {
    ...current.transfers,
    loadMatches,
    onLabel: (id, choice) => void change(() => client.labelTransfer!(id, choice), 'transfer'),
    onRemove: id => void change(() => client.removeTransfer!(id), 'transfer'),
    onConfirm: items => void change(() => client.confirmTransfers!(items), 'transfer'),
  };
  const split = client.split, unsplit = client.unsplit;
  const splits: Splits | undefined = split && unsplit ? {
    onSplit: (id, parts) => void change(() => split(id, parts), 'split'),
    onUnsplit: id => void change(() => unsplit(id), 'split'),
  } : undefined;
  return (
    <>
      <BudgetGate load={load} />
      {data && (
        <ReconcileSection month={month} allMonths={allMonths} busy={busy || suggesting} suggesting={suggesting} error={error} notice={notice}
          data={current} onMonth={setMonth} onAllMonths={setAllMonths} everything={everything} onEverything={setEverything} transfers={transfers} splits={splits}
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
