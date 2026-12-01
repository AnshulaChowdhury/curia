# ADR-083: The owner may put a proposed comment on another category

Date: 2026-11-30
Status: Accepted (amends ADR-078, ADR-081 and ADR-082)

## Context

A waiting comment could only be added where the assistant put it, or discarded. When the assistant chose a new or the
wrong category, the owner had to discard the card and ask again.

## Decision

- On the comment card, each comment that has a category offers every open category, with the proposed one selected.
- The choice is saved in the waiting proposal, so the card, Apply and a "yes" reply all use it. The proposed category is
  kept, so the choice can be undone.
- A choice that would repeat a comment the category already has, or gets from the same proposal, is refused.
- A comment moved off a category that does not exist yet no longer waits for it.
- When the budget changes put that category's amounts elsewhere (ADR-082), a comment the owner has moved stays where
  the owner put it. Its way back then leads where the amounts went.
- The choice is the owner's console's alone. The assistant cannot make it.

## Consequences

- A comment on a month alone has no category to choose.
- The assistant is not told of the choice; it reads the comments as they stand the next time.
