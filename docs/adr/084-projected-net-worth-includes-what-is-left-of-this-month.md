# ADR-084: Projected net worth includes what is left of this month

Date: 2026-11-30
Status: Accepted (amends ADR-069)

## Context

The projection started next month, because this month's money is partly in today's balances already. So the Budgets page
showed no net worth for this month, and every later month ignored whatever was still to come in or go out before it.

## Decision

- **This month ends at today's net worth plus what is still expected**: for each income category the budget less money
  received, and for each expense category the budget less money spent, neither below zero. Money in and out comes from
  the month's transactions, leaving out transfers as spending totals do. Savings is money kept, as before.
- Later months **run on from that figure**.
- Each month shows **opening net worth, income less expenses and closing net worth**. This month opens at today's net
  worth, so its income less expenses is only what is still expected; each later month opens where the one before ended.
- The figures say what they rest on: how many of the month's transactions have no category, or that there are none.
- Past months stay blank, since no balance history is kept. A view narrowed to labels still starts next month: it
  gives no running net worth.

Counting this month's whole budget was rejected (it counts twice whatever is already in the balances), as was showing
today's balances as this month's end (it ignores bills and pay still to come). Working back to an estimate for the 1st
from the month's transactions was rejected too: the owner wants the opening figure to be the calculated net worth.

## Consequences

- Mid-month, this month's opening figure is today's, not the 1st's, and its income less expenses differs from the
  budget rows above it, which show the whole month.
- This month is only as good as the imported, categorised transactions. Missing or uncategorised ones leave their
  budget counted as still to come although the balances may already include them.
- A bill paid early from another category, or money left unspent on purpose, still counts as to be spent.
- The budget specialist now also receives this month's remaining totals and transaction counts.
