# ADR-093: A split transaction carries its categories in parts, and every total by category reads one view

Date: 2026-12-04
Status: Accepted

## Context

One purchase often belongs to several categories: a store run that is partly groceries and partly household, or a dinner
that is half a company expense. Until now a transaction had exactly one category, and every total grouped by
`budget_transactions.category_id`: the month summary, the month's actuals behind net worth, filters by category or
category label, savings progress, and a category's transaction count.

Alternatives considered:

- **Copy the transaction into several rows**, one per category. Rejected: bank sync deduplicates by fingerprint, a copy
  is not a real bank row, and account balances and transfers would count it twice.
- **A JSON list of parts on the transaction.** Rejected: the database could not check categories, archive rules or the
  total, and every query would unpack it.
- **Splits made by rules** ("this store is always 70/30"). Left out by the owner for now: it complicates the rules format.

## Decision

- A **split** is a flag on the transaction plus rows in `budget_transaction_splits`: category, amount in cents and an
  optional note, in order. A split transaction has no category of its own and has source `you`, so the rules and the AI
  categoriser, which never change the owner's choices, leave it alone, and it is never "to categorise".
- **The database enforces the rules for every writer.** There are at least two parts, each non-zero and of the
  transaction's sign (no opposite-sign parts, by the owner's choice), adding up to the transaction exactly. Each category
  appears once. A part cannot go into an archived category. A transfer cannot be split. The total is checked at the end
  of the database transaction, as for transfers ([ADR-080](080-transfers-are-labels-on-transactions-the-owner-confirms.md)).
- **One view, `budget_allocations`,** returns an unsplit transaction as one row and a split one as one row per part.
  Every total by category reads it, so a new screen cannot forget splits.
- Filtering by a category lists a split transaction if any part matches, and its totals add only the matching parts.
- **Only the owner splits.** Choosing one category for the transaction ends the split. Labelling it a transfer keeps the
  parts in `before_transfer` and removing the label restores them, unless a category has been archived meanwhile.
  Archiving a category keeps its parts, and deleting it is refused while any part uses it.

## Consequences

- Past months stay correct after a split, and summaries, net worth actuals and savings progress agree.
- Company expense reports do not yet pick up parts: a split transaction is left off them until reports have one line
  per part (a later change, with the budget specialist reading and proposing splits).
- A pending bank transaction that is replaced by its posted version arrives unsplit; the owner splits it again.
- Writers that set `category_id` directly must clear the split first; the database refuses otherwise.
