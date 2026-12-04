# ADR-099: A business's pro forma is three statements built in code from versioned assumptions, and checked against an uploaded one

Date: 2026-12-04
Status: Accepted (uses ADR-085 versioning, ADR-096/097 proposals and files, ADR-098 personal projects)

## Context

The owner wants a pro forma for each business: profit and loss, cash flow and balance sheet, built from assumptions
(prices, volumes, growth, staff, costs, purchases, financing, working capital, tax), entered on a form or proposed by the
Project Manager, shown on a Pro forma tab and kept as an .xlsx. Many owners already have a pro forma in a spreadsheet;
they want to upload it, have its assumptions read into the model, and see that the model reproduces its totals.

Considered: having the model write the statements (unrepeatable, and nothing guarantees the balance sheet balances);
storing the statements (they would drift from the assumptions they came from); reading an uploaded spreadsheet's
formulas into the model (arbitrary layouts; the server parses no spreadsheet, ADR-097).

## Decision

- **The statements are worked out in code**, from the assumptions alone, whenever they are read: monthly for the whole
  horizon (3 or 5 years) and rolled up by year. Money is whole cents and each line is rounded once. Cash is derived from
  every movement, so the balance sheet balances to the cent every month by construction; a check confirms it, and a
  randomized test over two hundred businesses holds it to that.
- **Stated simplifications:** tax is paid in the month it falls due, with losses carried forward; payroll is paid in the
  month; suppliers are owed for direct costs and expenses, not payroll; receivables, inventory and payables follow
  days-of-activity; equipment is written down straight-line from the month it is bought; loans repay in level monthly
  payments starting the month after they are drawn.
- **The assumptions are versioned like the vision:** one draft, one current, the rest history; an adopted version never
  changes (a database trigger backs the store). Statements are never stored.
- **Calibration against an uploaded pro forma is done in code.** When assumptions are read from a spreadsheet, its own
  totals come with them as targets (measure, year, value, and the cell they came from). Each is compared with the model's
  figure for that year; within 2% matches, anything further is shown with how far off it is. An agent's word is never
  the check.
- **The workbook is generated, never parsed,** on the server: a plain Office Open XML package with a sheet per statement,
  the assumptions and the calibration. It can be downloaded or kept with the business's files, labelled a pro forma.
- **Businesses only:** a personal project keeps no pro forma; the store refuses one (ADR-098).

## Consequences

- The same assumptions always give the same statements, and the balance sheet cannot quietly fail to balance.
- A spreadsheet with mechanics the model does not have (seasonality curves, multi-rate tax, deferred revenue) cannot be
  matched exactly; calibration shows where and by how much rather than hiding it.
- Changing the engine changes the statements of every stored version on its next read; the assumptions, which are what
  the owner adopted, do not change.
