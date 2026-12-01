// The Budgets tab: the budget month by month, with the assistant beside it. Categories are looked after on their own tab.

import { useCallback, useEffect, useRef, useState } from 'react';
import { BudgetShell, BudgetGate } from './BudgetShell.js';
import { PlanGrid } from './PlanGrid.js';
import { BudgetsAssistant } from './chat/BudgetChat.js';
import { useBudgetChanges } from './useBudgetChanges.js';
import { budgetClient, type BudgetLoad, type BudgetsData } from './budget-data.js';
import { currentMonth, shiftMonth } from './budget-utils.js';

export default function BudgetsPage() {
  const [load, setLoad] = useState<BudgetLoad<BudgetsData> | null>(null);
  /** The last month asked for in the grid, when later than the budget already reaches. */
  const [through, setThrough] = useState<string | null>(null);
  const wanted = useRef(through);
  wanted.current = through;
  const asked = useRef(0);

  // Only the latest answer is applied. The budgets stay put while more months load.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await budgetClient.loadBudgets(currentMonth(), wanted.current);
    if (asked.current === mine) setLoad(result);
  }, []);
  useEffect(() => { void refresh(); }, [through, refresh]);
  const changed = useCallback(() => { void refresh(); }, [refresh]);
  const { message, saving, inTurn, save, retire } = useBudgetChanges(refresh);

  const data = load?.state === 'ok' ? load.data : null;
  const categories = data?.categories.filter(c => !c.archived) ?? [];

  return (
    <BudgetShell active="/budget/budgets" wide>
      <BudgetGate load={load} />
      {data && (
        <BudgetsAssistant plan={data.plan} saving={saving} onChanged={changed}>
          <PlanGrid plan={data.plan} current={currentMonth()} saving={saving} labels={data.labels} comments={data.comments}
            onAddComment={async (place, text) => { await budgetClient.addComment(place, text); await refresh(); }}
            onDeleteComment={async id => { await budgetClient.deleteComment(id); await refresh(); }}
            onLabel={(id, labelId) => save('that label', () => budgetClient.setCategoryLabel(id, labelId))}
            details={categories}
            onRename={(id, name) => save('that name', () => budgetClient.renameCategory(id, name))}
            onRetire={c => inTurn(async () => { await retire(c); await refresh(); })}
            onSet={(id, m, cents) => save('that amount', () => budgetClient.setMonthAmount(id, m, cents))}
            onType={(id, kind) => save('that type', () => budgetClient.setKind(id, kind))}
            onFill={(id, months, cents) => save('those amounts', () => budgetClient.setMonthAmounts(id, months, cents))}
            onAddMonths={count => setThrough(shiftMonth(data.plan.months[data.plan.months.length - 1]!, count))} />

          {message && <p className="bud-hint" role="status">{message}</p>}
        </BudgetsAssistant>
      )}
    </BudgetShell>
  );
}
