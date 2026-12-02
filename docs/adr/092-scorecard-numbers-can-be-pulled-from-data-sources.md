# ADR-092: Scorecard numbers can be pulled from data sources

Date: 2026-12-02
Status: Accepted

## Context

The scorecard (ADR-089) is typed by hand. Most of what a business watches already sits in a system that holds it: revenue and
expenses in the books, and later activity in other systems. Typing it again is slow and goes stale. Several sources are planned
(QuickBooks first); each reads a different system but must behave the same way for the scorecard.

Alternatives:

- **Let an agent fetch the numbers.** Slower, costs model calls, and a language model would be deciding what a figure is.
- **Write straight into the typed number.** The owner's number and the source's would overwrite each other, and a correction
  made by hand would be lost at the next reading.
- **One reading per measurable.** Many calls to the same report; QuickBooks answers every profit-and-loss measure for a
  location and class in one report.

## Decision

- **A source is a connector plus a row.** `venture_metric_sources` holds a source (for now one of kind `quickbooks`, since
  Curia has one QuickBooks company). A connector (`src/ventures/metrics/connector.ts`) names the measures it offers and reads
  weeks; it never writes to the database and never sees another system's credentials. No model is called anywhere.
- **A measurable can be pulled** (`source_kind = 'connector'`): it names a source, one of its measures and the choices that pick
  the part of the books it means (a location, a class). Its unit, whether it can be added up and how weeks combine come from
  the measure, so they cannot be changed. The database requires a connector measurable to name its source and measure.
- **The source's number sits beside the owner's.** A reading fills `value`; the owner's typed number (`override_value`) is
  never touched by a run and always wins. Clearing the owner's number brings the source's back.
- **Missing is never zero.** When the source answers with no data the week is `missing`. A group a report leaves out (no cost
  of goods sold, say) is a real zero for the range; a range with no data is not.
- **A week still open** is read up to today and kept as `partial`; a week that ended recently is `provisional` because late
  entries can change it. A roll-up counts the owner's number, else a source's number for a week that is over, and nothing for
  a week still open, so it never adds a half-finished week to finished ones.
- **Runs.** A scheduled run reads the last six weeks once a day, so late entries are caught; the owner can read now, or fill in
  up to 104 weeks back. The database allows one running run per source, and a run that stops moving for fifteen minutes is
  given up on. Weeks are handed over as they are read, so a failure late in a long read keeps its start. A failed run changes no
  existing number; it records why and the next scheduled try waits one hour, then two, four, up to a day.
- **QuickBooks** is read through the one connection that already exists (its tokens stay with it, refreshed one caller at a
  time): the profit and loss for each Monday-to-Sunday week on the accrual basis, filtered by location and class, and the
  balances (cash, owed to the company, owed by it) as of the day they are read, kept for the current week only. It only reads.
- **Owner-only** under `/api/ventures/sources`. Setting a source up, switching it on or off, reading now and filling in past
  weeks are the owner's; the Data tab shows the last reading, why one failed and whether QuickBooks is connected.

## Consequences

- Other sources (a push feed, GitHub, sheets, mail counts) are new connectors; the scorecard and roll-ups need no change.
- The days a reading covers follow the instance's timezone, not each business's, so a business in another timezone can see a
  week's edge a few hours off until the week is over.
- Businesses sharing one QuickBooks location cannot be told apart by it; each needs its own class, or typed numbers.
- A balance cannot be filled in for past weeks; it is kept from the day it is first read.
- A source cannot be deleted while a measurable pulls from it.
