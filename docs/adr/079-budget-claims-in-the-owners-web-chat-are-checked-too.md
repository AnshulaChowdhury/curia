# ADR-079: Budget claims in the owner's web chat are checked too

Date: 2026-11-30
Status: Accepted (amends ADR-068)

## Context

On the Budgets page, with no spreadsheet attached, the coordinator answered that the budget specialist had updated a
category, saved a comment and put a card up to approve. It had called no tool. ADR-068 checks only turns with a sheet
attached, and its patterns would not have recognised that wording. The Budgets page and the Chat page share one
conversation, so a turn does not say which page it came from.

## Decision

- Every message the owner types in the web chat, where the model can delegate, is checked for **claims about the
  budget**: that its specialist acted, that a card is there to approve, or that a budget or category was changed.
- Turns with a sheet attached are checked for those and for every ADR-068 claim.
- The remedy is ADR-068's: one more round with `delegate` required, then a fixed reply saying nothing was done.
- Turns Curia starts itself, such as the delivery of a late specialist result, are not checked.

## Consequences

- Other claims in an ordinary chat, such as a message said to be sent, are still not checked.
- A true remark about a card from an earlier turn is matched too: it costs a delegation, whose proposal replaces the one
  waiting.
- It still matches wording, so an unusual phrasing can slip past, and it does not verify what a delegation achieved: the
  card, not the reply, shows that something was proposed.
