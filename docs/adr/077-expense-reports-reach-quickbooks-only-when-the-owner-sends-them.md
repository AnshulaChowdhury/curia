# ADR-077: Expense reports reach QuickBooks as bills and bill payments, only when the owner sends them

Date: 2026-11-28
Status: Accepted

## Context

ADR-076 keeps company expense reports in Curia. They now have to reach the company's live QuickBooks books, once each, as accounts payable and its repayment. There is no sandbox phase (the owner's choice), a wrong or repeated entry has to be undone by hand, and an answer from QuickBooks can be lost on the way back.

Alternatives considered:

- **Send on a schedule, or on submit.** Rejected: the first sign of a mistake would be in the books.
- **Journal entries** instead of bills. QuickBooks would not track what is owed per report.
- **Post through the books agent.** It posts bank rows it pulls; reports need their own checks and a record in Curia.

## Decision

- A submitted report is a **Bill** to its payee (location on the bill; account, tax code and class per line; tax-inclusive). Repayment is a **BillPayment** from a bank or credit card account, one per movement of money and payee, linked to the bills it pays.
- **Only the owner's press writes**, one entry at a time, from a preview whose fingerprint must still match. One class posts, and only `bill` and `billpayment`. No agent, schedule or token can reach it.
- **Never twice:** the attempt is saved first; QuickBooks is searched for the entry's reference number (derived from the report or payments, with a marker in the note) before posting; the write is abandoned after a minute; one bill per report is a database constraint. An answer that is not a clear refusal (a timeout, conflict or rate limit is not one) leaves the attempt to be **checked** or, after two minutes, **dropped** by the owner, never assumed. There is deliberately no "send again": a retry is a new preview with every check made afresh, and the same entry keeps its request id.
- **Compare what came back** (total, payee, date, location, reference, marker and currency; each line's account, tax code and class, and its amount when QuickBooks gives it with tax; for a payment also the account and the bills paid), again before any payment of that bill. A choice QuickBooks does not report back counts as a difference. A difference is shown and blocks that bill's payments. Curia never deletes or edits anything in QuickBooks.
- **Money QuickBooks already holds** is looked for before a payment: entries the books agent reports making, and the same amount on the payment account within a week. An entry the agent made, or a row the books run had found with the same amount still on its day, blocks the send; other matches must be confirmed by name. An existing payment of those bills can be linked, and what is counted against it never exceeds what it pays. So must any such payment not yet counted here, a bill owing less than the payments sent from here would leave, and a payment already sent from here for the same amount within a week. An entry that is another attempt made here is recorded only by checking that attempt.
- **One company.** Each send records the QuickBooks company it was made in; while another is connected, Curia does nothing with it.
- A report with a bill in QuickBooks cannot be reopened, and a sent payment cannot be removed, until the entry is removed there and Curia is refreshed.

## Consequences

- Nothing reaches the books without being seen, at the cost of a press per bill and per payment.
- Amounts are sent tax-inclusive with the full amount on each line, as the books service sends purchases. Intuit's reference does not settle how a bill reads them, and negative (refund) lines are untested; a difference shows only after the first such bill exists, flagged for the owner to remove.
- Money entered in QuickBooks under another amount, on another account or more than a week away is not found; the owner is asked to check only where the books run or agent had seen the row.
- QuickBooks does not report reconciliation status; "In QuickBooks" means the entry is there and agrees.
- The unapplied part of a bank row stays held and is booked by nobody.
