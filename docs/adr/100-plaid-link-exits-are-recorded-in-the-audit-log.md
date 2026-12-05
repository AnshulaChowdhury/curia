# ADR-100: Plaid Link exits are recorded in the audit log

Date: 2026-12-04
Status: Accepted

## Context

Connecting a bank happens in Plaid Link, a window Plaid draws in the owner's browser
([ADR-063](063-bank-feeds-for-the-budget-come-from-plaid-inside-curia.md)). When the bank sign-in fails (wrong password,
a verification code that never arrived, the bank down) or the window is closed, Plaid tells only the browser. The console
showed Plaid's message and kept nothing. On 2026-11-30 two attempts to connect a bank ended this way, and the server held
no trace of why: only that a link token had been made and no connection followed.

Alternatives considered:

- **Plaid's webhooks or Link events API.** Rejected for now: a webhook needs a public endpoint and its own verification,
  and the dashboard already holds the sessions; the browser has the reason the moment the window closes.
- **The server log only.** Rejected by the owner: they want these in the audit log, as their own action.

## Decision

- When Plaid Link closes without connecting, the console sends `POST /api/budget/banks/link-exit` with Plaid's error type,
  code and displayed message, the step reached, the bank chosen, and Plaid's session and request ids. Nothing typed into
  Plaid's window is read or sent. Every exit is reported, with an error (`failure`) or without (`cancelled`), because the
  step reached shows where a sign-in stopped even when Plaid gave no error.
- The owner-only route keeps only fields with Plaid's shape (codes, step names, ids), strips control characters and
  secrets from text, and publishes `budget.bank_link_exit` on the bus as the system layer, as the Documents page does
  for its console actions. The audit logger records it in `audit_log` with **action `link_bank`**, a new value in spec
  10's taxonomy, so these are listed with `WHERE action = 'link_bank'`. A failure is also logged as a warning.
- Reporting never changes what the owner sees: if it cannot be sent, the console logs that and carries on.

## Consequences

- A failed bank sign-in now leaves a tamper-evident record with Plaid's reason, the bank and the session id to look up
  in the Plaid Dashboard.
- The record is what the browser reported. A closed tab or a script blocked before `onExit` runs leaves none.
- `budget.bank_link_exit` is a new bus event type, a public API surface.
