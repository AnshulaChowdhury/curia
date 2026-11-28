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

## Amendment (2026-11-28): the model step

- **A tool-less call** (`src/budget/categoriser.ts`, through `InfraLlm`, fast tier) is asked about what no rule
  matches: once per merchant and direction, 40 to a call. It runs after a bank sync or file import that added
  something, once at startup for what is waiting, and from the "Categorize with AI" button.
- **What leaves Curia:** payee, description, amount and date, with category names and types. No account, label or
  balance. Calls are metered and kept in the AI call archive like any other.
- **An answer is only a guess.** It is accepted when it names an open category that fits the direction of the money
  with confidence of 0.6 or more, never over a rule's or the owner's choice, and it counts toward spending until changed.
- A transaction the model could not answer is not asked about again unless the owner presses the button.
- **Cost:** each run spends model credit. A background run asks about at most 1000 merchants, the button 200.

