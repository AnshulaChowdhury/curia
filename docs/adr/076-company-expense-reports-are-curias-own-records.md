# ADR-076: Company expense reports are Curia's own records, built from the household budget

Date: 2026-11-28
Status: Accepted

## Context

The owners pay some company expenses personally. The company owes each of them for it (accounts payable, not a shareholder loan) and repays it with bank payments, sometimes in parts and sometimes one payment for several reports. QuickBooks must end up with the expenses and their repayment, once each.

Alternatives considered:

- **Enter each expense straight into QuickBooks and reconcile there.** QuickBooks' API does not report reconciliation status, and nothing could be checked before it reached the books.
- **Book against a shareholder loan account.** Rejected by the owner: this is not a loan.
- **Reports made by hand** (select transactions and send them). More to do each month, and easy to miss or repeat an expense.
- **Mark each bank account as personal or company.** Rejected by the owner: the categories decide, and account labels already say whose account it is.

## Decision

- A **budget category** marked Company Expense decides what is claimed, and carries the QuickBooks location, class, expense account and tax code.
- **Reports are derived**: one draft per period (monthly unless changed), location and account label, rebuilt from the budget by one idempotent function. Each label names the vendor repaid. A submitted report is fixed, with its own copy of every line; later expenses go to the next open report.
- **Repayment is tracked in Curia** against submitted reports, from Company Books bank rows or entered by hand. The database enforces that a report is never paid beyond its total, a bank row never applied beyond its amount, and a transaction never on two reports.
- A bank row with any of it applied is **held**: it cannot be approved, is never handed to the books agent, and a later push cannot rewrite it. Because row ids change between batches, the same bank transaction is also recognised by account, the bank's transaction id and the amount. One advisory lock serialises approving, handing over and applying.
- **Nothing writes to QuickBooks yet.** It is only read, for the lists. Sending bills and bill payments is a separate change, made only on the owner's button press.
- Owner only. No agent gets a way to read or change any of this.

## Consequences

- The household budget's figures do not change; the books receive only expenses in categories the owner marked.
- Until the push exists, held rows are booked by nobody, including any part of a row not applied.
- A bank row without a transaction id (a CSV file) and a payment entered by hand can only be warned about as possible duplicates, not held.
- A row the agent collected before its approval was undone can still be posted by it. Curia records that a row was handed over and asks the owner to check before applying it.
- Renaming or relabelling accounts, or changing the frequency, regroups drafts; a draft's own payee and date are lost when it empties.
