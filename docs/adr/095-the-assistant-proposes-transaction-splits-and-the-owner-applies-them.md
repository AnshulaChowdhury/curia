# ADR-095: The assistant proposes transaction splits, and the owner applies them

Date: 2026-12-04
Status: Accepted

## Context

The owner can split a transaction across categories ([ADR-093](093-a-split-transaction-carries-its-categories-in-parts.md))
and asked for the budget assistant to read splits and propose them. The specialist is read-only by design
([ADR-062](062-the-budget-specialist-is-read-only.md)). Its other writes are proposals the owner applies from a card in
the web chat: budget changes ([ADR-067](067-the-assistant-proposes-budget-changes-and-the-owner-applies-them.md)), rules
and comments ([ADR-078](078-the-assistant-proposes-budget-comments-and-the-owner-applies-them.md)). Until now its
transactions had no ids, so it could not name one, and a split one read as uncategorised.

Alternatives considered:

- **A tool that splits directly.** Rejected: it breaks ADR-062, and a wrong split moves spending between categories
  without the owner seeing it.
- **Splits as part of the budget-changes proposal.** Rejected: that card edits categories and amounts by month; a split
  is about one transaction, and mixing them would make a "yes" approve two kinds of change at once.

## Decision

- The specialist's transactions carry their **id** and, for a split one, its **parts** (category, dollars, note).
- **budget-split-propose** stores a proposal for the chat the delegation came from, never one named in its input. It names
  each transaction by id and each part by an open category's name and a positive dollar amount, and the store refuses
  anything that would not apply: an unknown transaction or category, a transfer, a category twice, parts of mixed signs,
  more than two decimals, or parts that do not add up exactly. It replaces any split proposal waiting in that chat.
- The card is drawn from what was stored: each transaction as it was proposed, and its parts.
- **Only the owner's console applies it**, with Apply or a "yes" when it is the only proposal waiting. Applying splits
  every transaction or none, through the same database rules as the owner's own splits, and refuses if a category's
  name or a transaction's amount has changed since the card was shown.
- The check on unbacked claims ([ADR-079](079-budget-claims-in-the-owners-web-chat-are-checked-too.md)) also catches a
  reply saying a transaction was split, or that a split card is waiting, when no tool ran.

## Consequences

- The assistant can suggest splits from what the owner says ("half of that was for the office") and the owner keeps the
  decision.
- A split proposal expires after 24 hours, like the others.
- The specialist's always-on prompt names the new tool in one sentence; how to call it lives in the tool description
  (ADR-046). Whether the model calls it well is untested with a real model.
