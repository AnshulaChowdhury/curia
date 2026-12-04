# Split budget transactions across categories — plan

Approved 2026-12-04. Decision record: [ADR-093](../adr/093-a-split-transaction-carries-its-categories-in-parts.md).

## Owner's decisions

- Company expense reports pick up the parts in company-expense categories: yes.
- The budget specialist reads splits and proposes them for the owner's "yes": yes.
- Splits made automatically by rules: not now.
- Parts of the opposite sign to the transaction: not allowed.

## Pull requests

1. **Data and totals** — migration 157 (`budget_transaction_splits`, the `split` flag, `budget_allocations`), store
   `split` / `unsplit`, `PUT` / `DELETE /api/budget/transactions/:id/split`, every total by category on the view,
   transfers keep and restore parts.
2. **Screen** — a Split action on transaction rows (Categorise, Reconcile): one row per part (category, amount or %),
   "left to assign", Unsplit; split rows show their parts. Percent is converted to cents in the browser; the last part
   takes the rounding.
3. **Company expenses** ([ADR-094](../adr/094-a-company-expense-line-is-a-transaction-or-one-part-of-a-split.md)) —
   one report line per part in a company-expense category; `expense_report_lines` keyed by transaction and part
   category (migration 158). Leaving off stays per transaction. Submitted reports unchanged, part lines flagged when
   the split changes.
4. **Assistant** ([ADR-095](../adr/095-the-assistant-proposes-transaction-splits-and-the-owner-applies-them.md)) —
   the specialist's transactions carry ids and parts; `budget-split-propose` stores a proposal (migration 159) shown on
   a card in the web chat and applied, all or none, only by the owner (Apply or "yes"). budget-summary already counted
   parts through `budget_allocations` (PR 1).
