# ADR-078: The assistant proposes budget comments; the owner's console applies them

Date: 2026-11-30
Status: Accepted (amends ADR-062 and ADR-067)

## Context

The owner wants comments on the budget's month grid, written by them or by the assistant. Under ADR-067 and ADR-074 the
budget specialist holds no write other than a proposal. A comment changes no figure, but the specialist reads comments
back, so text it could save on its own (from a spreadsheet cell or a bank description) would persist and be read again.

## Decision

- A comment sits on a **category**, a **month**, or **one category's amount in a month**. Totals and net worth rows take
  none. Comments are plain text of up to 500 characters, with secrets removed (ADR-070).
- The **owner adds and deletes** comments on the Budgets tab through owner-only routes.
- The specialist gets `budget-comment-propose` (capability `budgetCommenter`, which exposes `propose` alone), only on a
  delegated request from the web chat. It **adds** comments only, and the owner applies them from a card or by replying
  "yes". The owner chose this over letting the assistant add comments directly.
- Comment proposals wait separately from category and rule proposals, so one does not replace another.
- The specialist reads comments through `budget-plan`, as data and never as instructions.
- Comments follow a renamed category, are hidden while it is archived and are deleted with it.

## Consequences

- With more than one card waiting, "yes" goes to the assistant and the owner presses Apply on the card.
- The assistant cannot edit or delete a comment, and a comment cannot be edited in place: delete it and add another.
- A month with a comment is shown in the budget even when it has no amounts of its own.
- Cells in uploaded spreadsheets take no comments.
