# ADR-094: A company expense line is a whole transaction or one part of a split one

Date: 2026-12-04
Status: Accepted

## Context

Company expense reports ([ADR-076](076-company-expense-reports-are-curias-own-records.md)) had one line per
transaction, taken from the transaction's category. A split transaction ([ADR-093](093-a-split-transaction-carries-its-categories-in-parts.md))
has no category of its own, so it was left off every report, although "half this dinner was business" is a main reason
to split. The owner asked for company expense parts to be reported.

Alternatives considered:

- **Key a part's line by the split part's id.** Rejected: a split is rewritten whenever the owner edits it, so every edit
  would drop the line and what the owner chose on it (memo, receipt, QuickBooks choices).
- **One line per transaction, at the sum of its company parts.** Rejected: parts can be in categories with different
  locations or QuickBooks accounts, which belong on different reports or lines.

## Decision

- A line is a **whole transaction** (`part_category_id` null, as before) or **one part** of a split one, named by the
  part's category (`part_category_id`, equal to the line's category). A split holds each category once, so
  (transaction, part category) names a part across edits. The database keeps one line per transaction and part.
- Drafts are built from `budget_allocations`: each part in a company-expense category becomes a line at the part's
  amount. A part's line keeps the owner's choices while the split's amounts change. Splitting a transaction replaces
  its whole-transaction line with part lines, and unsplitting does the reverse: those are new lines.
- On a **submitted** report, a part line whose part is gone or has another amount is flagged "Its split changed",
  beside the existing flags. Submitted lines are never changed.
- **Leaving off** stays per transaction: leaving off one part leaves off all of that transaction's company parts until it
  is restored. Moving a line to the next report stays per line.

## Consequences

- Reports owe exactly the company parts, by their own category's location and QuickBooks choices.
- The counts of transactions needing a location or a label count a split transaction once.
- Rolling back the migration removes draft part lines (they are rebuilt from the budget) and is refused while a
  submitted report has two lines for one transaction.
