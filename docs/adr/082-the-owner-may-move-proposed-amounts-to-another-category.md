# ADR-082: The owner may put proposed amounts on another category

Date: 2026-11-30
Status: Accepted (amends ADR-067 and ADR-081)

## Context

A waiting budget proposal could be edited (amounts and type) but not redirected. When the assistant proposed a new
category, or the wrong existing one, the owner had to discard the card and ask again.

## Decision

- On the card, the owner can put a row's amounts, as edited, on any open category no other row is changing, or back on
  the one proposed. Only rows with amounts can be moved; an archive cannot.
- The category chosen keeps its name and type. The amounts replace what it holds in those months, and the card shows
  what each month held. A new category or rename that was proposed for the row then does not happen.
- The proposed row is kept in the stored proposal, so the choice can be undone and a change to the original category is
  still noticed.
- Applying also moves comments waiting for a category that will now not exist (a new one, or a new name) to the chosen
  one. Their card shows it before the owner applies them. Comments on an existing category stay on it.
- The choice is the owner's console's alone, like every other change to a waiting proposal.

## Consequences

- Two rows cannot be merged onto one category: one of them has to stay where it is, or the card is discarded.
- Amounts are replaced, not added to what the chosen category already has.
- The assistant is not told of the choice; it reads the budget as it stands the next time.
