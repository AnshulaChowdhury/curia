# ADR-074: The assistant proposes categorisation rules; the owner's console applies them

Date: 2026-11-28
Status: Accepted (amends ADR-062 and ADR-073)

## Context

The owner wants the budget specialist's help filling in the categorisation rules (ADR-073), from the Rules page.
ADR-062 lets the specialist change nothing, and rules act on every future transaction.

## Decision

- The specialist gets two tools through one capability, `budgetRuleAssistant`, which exposes `read` and `propose`
  alone: `budget-rules-read` (open categories, current rules, merchants no rule covers) and `budget-rules-propose`.
- A proposal changes **no rule and no transaction**. It is made only on a delegated request from the web chat, records
  each change with the category the rule named then and how many transactions it would affect, waits 24 hours, and is
  replaced by a newer one.
- **Only the signed-in owner's routes apply it**, from a card, or the owner's "yes" while it is the only card waiting.
  If any named rule or category changed meanwhile, nothing is applied.
- The Rules page shows the owner's one web conversation beside the document; Apply waits while it has unsaved edits.

## Consequences

- Merchant names and one bank description for each reach the model and the audit log. They are bank text: the tool
  description calls them data, and the worst a hostile one can do is shape a proposal the owner reads before applying.
- Counts are as of the proposal; the figure after applying can differ.
- The assistant does not see the page: it works from what its tools return.
