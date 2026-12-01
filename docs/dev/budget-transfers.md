# Budget transfers and savings

Money moved between the owner's own accounts, and what of it was saved ([ADR-080](../adr/080-transfers-are-labels-on-transactions-the-owner-confirms.md)).

## Using it

1. **Household Budget → Categories:** under each savings category, add the accounts that count towards it. Tick **Other activity isn't spending or income** for an account whose trades, interest and fees should be ignored.
2. **Household Budget → Categorize:** confirm the suggested transfers, or choose **Transfer** in a row's category box and name the other account. A matching amount there within five days is offered as the other side.
3. Tick **All transactions** to label, change or remove the label on one already categorised.
4. **Household Budget → Overview** shows saved against planned, for the month and the year so far.

To reject a suggestion, choose a category for the transaction.

An account on a category that is archived, or no longer a savings one, counts towards nothing and can be added to another.

## How it is stored

- `budget_transactions.transfer`, `transfer_account` (null: outside), `transfer_peer_id` (the other side) and `before_transfer` (the category to go back to). `budget_transfer_peer_check` holds two sides to each other at commit.
- `budget_savings_accounts`: account name, savings category, and whether its other activity is set aside.
- `budget_set_aside(account, source, transfer)` is true for what is not spending or income. Every query that totals transactions, or lists those waiting for a category, uses it.
- Writes go through `TransferStore`, holding the rules lock and the expense report lock. Choosing a category (`BudgetStore.categorise`, `approve`) removes the label from both sides.

## Routes

All need the owner's session; see the header of `src/channels/http/routes/budget-transfers.ts`.
