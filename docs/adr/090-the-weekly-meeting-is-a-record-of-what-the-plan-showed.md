# ADR-090: The weekly meeting is a record of what the plan showed

Date: 2026-12-02
Status: Accepted

## Context

A business plan (vision, rocks, scorecard, issues, to-dos) only works if it is looked at in the same order every week. The
owner needs a short, repeatable meeting that does that, with the plan's live numbers beside each part, and a record of each
one that does not drift: later changes to a target, a rock or an issue must not rewrite what a past meeting saw.

Alternatives:

- **A page that only reads the plan.** There would be no notes, no rating and no record, and nothing to look back on.
- **Copy the plan into each meeting as it goes.** Heavy, and it duplicates data that already has an owner.
- **Keep notes and a rating while open; take one snapshot on closing.**

## Decision

- **`venture_meetings`** (migration 154): one row per meeting, with a kind (`weekly` now; quarterly and yearly use the same
  table in the planning step), a status (open, closed), the day it was held in the business's timezone, short notes per part,
  the owner's rating (1 to 10) and, once closed, a snapshot. At most one meeting of a kind is open in a business at a time.
- **A fixed agenda**: check-in, scorecard, rocks, headlines, to-dos, issues, wrap-up. The page shows the live scorecard,
  rocks, to-dos and issues beside the parts that use them, and a few changes can be made on the spot (a rock's status, a to-do
  done or added, an issue solved or raised) through those pieces' own routes. **The meeting store changes none of them.**
- **Notes are plain text**, up to 2,000 characters a part, with anything shaped like a secret removed (ADR-070), kept while
  the meeting is open.
- **Closing needs a rating** and records: the scorecard (this week's and last week's number for each live measurable, its goal
  and whether it was on track), the quarter's rocks (status and how many of their tasks are done), the share of to-dos due in
  the seven days up to the meeting that were done, and which issues were solved or raised during it and how many stay open.
- **A closed meeting never changes**, in the store and in a database trigger. A meeting started by mistake can be thrown away
  while it is open; a closed one is a record.
- **Owner-only**, session auth; no agent reaches any of it. The meeting does not send, schedule or wake anything.

## Consequences

- A look back at a past meeting shows what that meeting saw, whatever the plan became.
- The snapshot is a summary: it does not keep every number of the scorecard or every task, only what the meeting judged.
- Each business keeps its own meetings; a parent's meeting does not include the businesses below it.
- Holding the meeting is the owner's: nothing starts one on a schedule.
