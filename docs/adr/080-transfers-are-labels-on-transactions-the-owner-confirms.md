# ADR-080: A transfer is a label the owner puts on a transaction, and savings are counted from transfers

Date: 2026-11-30
Status: Accepted

## Context

Money moved between the owner's own accounts looked like spending and income, and savings categories had plans with nothing to set against them ([ADR-073](073-budget-categories-the-owner-approves-become-rules-in-a-yaml-document.md) left transfers to the owner). Accounts such as retirement accounts sync into the budget, sometimes with their own activity.

Alternatives considered:

- **A page of transfers** with its own records. Rejected by the owner: a label on the transaction is simpler.
- **A transfer category type.** A category cannot say which account the money went to, and two sides would count twice.
- **Pair and label automatically.** Rejected: equal amounts in two accounts are often unrelated, and a wrong pair hides real spending.

## Decision

- A **transfer** is a flag on a transaction with the other account, or "outside these accounts". It has no category. When both sides are stored they point at each other, and the database checks that they match.
- **Only the owner labels**, by hand or by confirming a suggestion. Suggestions are computed when asked for: the opposite amount in another account within five days, where the wording or a savings or card account says money moved, never using a row the owner categorised; or a one-sided transfer labelled before for the same payee.
- Transfers are left out of spending, income, trends, "to categorise", rules, AI suggestions and company expenses. A transaction on a submitted expense report cannot be labelled one. Removing the label, or choosing a category, gives back what was there.
- Each **savings category** names the accounts that count towards it. **Saved** is transfers into them, less transfers out, plus money categorised straight into the category from other accounts. It is set against the category's monthly plan, and recalculated from the current choices.
- An account can be marked as holding savings only: its activity that nobody categorised is then not spending or income.
- The budget specialist can see that a transaction is a transfer. It cannot label one.

## Consequences

- Past months change as transfers are labelled or accounts are assigned.
- Until labelled, a transfer counts as it did before, including card payments.
- A one-sided transfer into an account whose own record of it arrives later counts once: the arriving row counts for nothing until the two are joined.
- Rules cannot label transfers, so a recurring one-sided transfer is confirmed each time.
- Savings count money moved, not investment growth or holdings.
