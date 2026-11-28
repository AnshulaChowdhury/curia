# ADR-073: Categories the owner approves become rules in a YAML document

Date: 2026-11-28
Status: Accepted

## Context

Bank transactions arrive uncategorised and the owner categorised each by hand. The owner wants each approved choice
kept as a rule in YAML, rules run first, and a model asked only about what is left, so that less is left over time.
The budget already stored one YAML rules document that nothing applied.

## Decision

- **Rules run first**, when transactions arrive, and match a merchant exactly (`payee`) or by words (`contains`),
  optionally for money in or out only. A merchant is compared without store numbers and reference codes.
- **An approval with "Remember" becomes a `payee` rule** for that merchant and direction, replacing the earlier one.
  "Remember" starts off for descriptions that say how money moved (transfers, cheques, withdrawals, payments).
- **A rule-made category always follows the rules.** Editing a rule re-categorises what it categorised, deleting one
  leaves those uncategorised, and renaming a category updates its rules. A category the owner chose never changes.
  Transactions of an archived category keep it.
- **The model step comes separately and is tool-less:** it can only suggest a category for the owner to approve
  (`source = 'agent_guess'`). No agent can write a rule or a category (ADR-062 stands).

## Consequences

- Past months' figures can change when a rule is edited. That is also how a mistaken rule is undone.
- The one transaction the owner clicked keeps their choice even if it was a mistake; no screen lists settled
  transactions to change it.
- Curia rewrites the document when it adds a rule, so comments in it are not kept. It holds up to 256 KB.
- Transfers between the owner's own accounts have no category type and are left to the owner.
