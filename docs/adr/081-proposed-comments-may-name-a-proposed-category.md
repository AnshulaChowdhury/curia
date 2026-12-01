# ADR-081: A proposed comment may name a category that is itself only proposed

Date: 2026-11-30
Status: Accepted (amends ADR-078)

## Context

The owner asked for a new category with a comment explaining it. The specialist proposed the category and then the
comment, which was refused because the category did not exist yet. The owner was told comments could not be written.
Waiting for the first card to be applied before proposing the comment takes a second request, and the research behind
the comment is by then gone from the specialist's view.

## Decision

- `budget-comment-propose` also accepts a category that the budget proposal waiting **in the same chat** would create,
  or rename a category to. The comment is stored with the name and no category id.
- It is applied only once an open category has that name. Until then the card says which names are missing, Apply is
  disabled, "yes" does not count it, and the server refuses. Nothing is partly added.
- Approvals stay separate: the owner applies the budget changes, then the comments.

## Consequences

- With both cards waiting, "yes" applies the budget changes, and a second "yes" adds the comments.
- If the budget changes are discarded or replaced without that category, the comments cannot be added; the owner
  discards them. A category of that name made by hand satisfies them.
- The specialist must call `budget-propose` first. In the other order the comment is refused with that instruction.
