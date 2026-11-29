// Whether a waiting proposal still fits the budget on screen. The server refuses to apply one that does not; this says
// so before the owner tries, for the categories and months the page shows.

import { formatMonth, type BudgetPlan } from '../budget-utils.js';
import type { Proposal } from './proposal-client.js';

const again = 'so it cannot be applied. Ask for a new proposal.';

/** Why the proposal no longer fits, naming the first difference found; null when nothing on screen differs. */
export function staleFigures(proposal: Proposal, plan: BudgetPlan): string | null {
  const byName = new Map(plan.categories.map(c => [c.name.toLowerCase(), c]));
  for (const row of proposal.rows) {
    const name = row.renameFrom ?? row.name;
    const category = byName.get(name.toLowerCase());
    if (row.action === 'create') {
      if (category) return `A category called ${row.name} now exists, ${again}`;
      continue;
    }
    if (!category || (row.previousKind && category.kind !== row.previousKind)) return `${name} has changed since this was proposed, ${again}`;
    for (const a of row.amounts) {
      // An amount cleared on the card sets nothing, so what the month holds now does not matter.
      const at = a.cents === null ? -1 : plan.months.indexOf(a.month);
      if (at >= 0 && (category.amounts[at]?.cents ?? null) !== a.was) return `${name} in ${formatMonth(a.month)} has changed since this was proposed, ${again}`;
    }
  }
  return null;
}
