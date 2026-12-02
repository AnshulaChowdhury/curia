# ADR-091: Planning meetings carry rocks on and record a health check

Date: 2026-12-02
Status: Accepted

## Context

The weekly meeting (ADR-090) keeps a business on its plan. Every quarter the plan itself has to be renewed: look back at the
rocks, decide what carries on, set the next quarter's, check that the vision still holds, and once a year do the same for the
year's goals. Without a place for it, unfinished rocks quietly vanish at the end of a quarter, or are retyped by hand and lose
their tasks and their history.

Alternatives:

- **Edit the old rock's quarter.** A rock would then claim to have been in a quarter it was not, and the quarter's record would
  change after the fact (a rock stays in its quarter, ADR-087).
- **Copy the rock with no link back.** Nothing would show which rocks were carried, or how often.
- **A separate planning feature.** More to build, and two ways to hold a meeting.

## Decision

- **Planning meetings are meetings** (migration 155): the `quarterly` and `annual` kinds of the same table. One of each kind may
  be open at a time, beside a weekly one. A planning meeting reviews one quarter (`quarter_start`): the one that holds today,
  or another the owner names (planning held early in a new quarter reviews the one just ended).
- **The agenda** is check-in, review (the quarter's rocks; for a year also the year's goals), health check, vision, next
  quarter (for a year also the next year's goals), issues, wrap-up. Notes are kept per part, as for the weekly meeting.
- **Carrying a rock on** makes the same rock (words, owner, goal while that goal is live, company flag) in the next quarter,
  due on its last day, remembering which it came from. The tasks not yet done move across; the old rock keeps the ones that
  were. The old rock, if still on or off track, is marked not done. A rock is carried once, and a dropped one not at all.
- **A health check** rates six parts of the business from 1 to 5: vision, people, data, issues, process, traction. The
  wording of each is Curia's own. All six must be rated before a planning meeting can close.
- **The vision** is looked at, not edited, in the meeting: it shows what is in force and whether a draft is waiting, and the
  owner revises and adopts it on the Vision tab. The record keeps which version was in force.
- **Closing** records a snapshot: the reviewed quarter's rocks as they ended (and whether each was carried), the next quarter's
  rocks as left, for a year the goals reviewed and those set for the next, the scorecard, the six ratings, the vision in force
  and what happened to the issues. As for any meeting, a closed one never changes.
- **Owner-only**, session auth. Nothing schedules or starts a planning meeting.

## Consequences

- A quarter's record survives the next: carried rocks are new rows linked to the old, not the old rows moved.
- A rock that is carried repeatedly forms a chain, which a later view can show.
- Carrying moves open tasks, so the old rock's task count falls to what was finished; its snapshot is taken after carrying.
- A year's goals are not carried automatically: the owner sets the next year's goals, which keeps each year's list deliberate.
- The health check is a record for the owner, not a score shared anywhere.
