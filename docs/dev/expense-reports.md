# Company expense reports

Expenses paid personally for the company, reported by period and repaid from the company account ([ADR-076](../adr/076-company-expense-reports-are-curias-own-records.md)). Code is in `src/expenses/`, migration 144.

## Using it

1. **Household Budget → Categories:** tick **Company Expense** on a category and choose its QuickBooks Location, Class, expense account and tax code. Nothing reaches a report without a Location.
2. **Household Budget → Overview:** give each account a label.
3. **Company Books → Expense reports:** set the frequency and start date, and the vendor paid for each label. Drafts appear when the page is opened.
4. Review a draft and submit it. It needs a payee, a total above zero, and an account, tax code and class on every line.
5. Apply bank payments, or enter one by hand, until the report is paid.
6. On the report, **Preview bill**, check it, and send it. Then **Preview for QuickBooks** on each payment, choose the account it was paid from, and send it.

QuickBooks is written only by those two Send buttons ([ADR-077](../adr/077-expense-reports-reach-quickbooks-only-when-the-owner-sends-them.md)).

## When something is not as expected

| Status | Meaning | What to do |
|---|---|---|
| Needs checking, No answer yet | No clear answer from QuickBooks | **Check QuickBooks**. If it is not there, look in QuickBooks too, wait two minutes, **Drop this attempt** and preview again |
| Differs in QuickBooks | The entry does not match what was sent | Delete or correct it in QuickBooks, then **Refresh from QuickBooks** |
| Removed in QuickBooks | It was deleted there | **Forget it**, then preview again. Forget payments before their bill |

A payment already entered in QuickBooks can be **linked** from the preview instead of sent. Where its date or account differs, tick that first. The preview also asks before sending when QuickBooks has a payment of the bill not counted here, shows less owing than expected, or Curia already sent the same amount within a week.

What was sent to one QuickBooks company is left alone while another is connected: reconnect the first to check, refresh or forget it.

## How drafts are built

`ExpenseStore.rebuild` runs on `POST /api/books/expense-reports/refresh` and after changes that move lines. A transaction qualifies when it is on or after the start date, its category is a company expense with a Location, it is not on a submitted report and the owner has not left it off. Its draft is the period holding its date (or the later date it was moved to), its Location and its account's label. If a submitted report already has that key, the next open period is used.

Line choices (account, tax code, class) are null while inherited from the category and are copied into `submitted_refs` on submit. Weeks start on Monday, two-week periods are counted from 1970-01-05, and quarters are calendar quarters.

## Rules the database enforces

| Rule | Enforced by |
|---|---|
| A transaction is on at most one report | `expense_line_one_report` |
| One draft per period, Location and label | `expense_reports_one_draft` |
| A submitted report's lines are fixed, except the receipt tick | `expense_line_guard` |
| Paid never exceeds the total; only submitted reports are paid | checks on `expense_reports` |
| A bank row is never applied beyond its amount | `expense_bank_within_amount` |
| Payments are added or removed, never edited | `expense_payment_totals` |

## Routes

All need the owner's session; see the header of `src/channels/http/routes/expense-reports.ts`. A payment that needs checking answers 409 with `warnings`, and is recorded when sent again with their kinds in `confirm`.
