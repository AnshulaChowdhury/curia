# ADR-075: The budget specialist answers by the owner's labels

Date: 2026-11-28
Status: Accepted (amends ADR-062 and ADR-069)

## Context

Two people share one budget and label accounts and categories (a name, "Joint"). The owner wants to ask the budget
specialist about any of those. ADR-062 and ADR-069 give it totals only and no account.

## Decision

- The read tools take `labels`. An unknown, empty or malformed value is refused with the labels that exist; nothing is
  ever answered unfiltered when a label was asked for.
- **Budgeted amounts and spending against them** use category labels for both figures. **Transactions** use account
  labels, or category labels with `labelBy`. **Net worth today** uses account labels; **months ahead** use category
  labels and give income less expenses only. No projected net worth is given for a label, because accounts and
  categories are labelled separately.
- Curia does the filtering and adding up, in the query before any row limit, and says what was left out.
- `BudgetReader` gains no method: the label list is a read-only dependency. The specialist cannot change labels.

## Consequences

- **A label on a single account discloses that account's balance** to the model and the audit log, which ADR-062 and
  ADR-069 otherwise kept from the specialist. Unlabelled balances are not given.
- Label names, which may be people's names, reach the model and the audit log.
- File-imported accounts have no balance, so a label's net worth can leave them out; the answer says how many.
