# ADR-088: Issues are worked through in three steps and never deleted

Date: 2026-12-02
Status: Accepted

## Context

Each business needs a list of what is going wrong or could go right, worked through in a regular rhythm rather than lost in
chat or email: identify what the issue is and what is behind it, discuss it, then decide and act. Short-term issues are for the
weeks ahead; long-term ones wait for their time and belong with the vision. Curia has tasks, but an issue is not a task: it
is the question that tasks come out of.

Alternatives:

- **Issues as tagged tasks.** There is nowhere to keep the three steps, the ranking or the difference between short and long
  term, and a task is closed by doing it, not by deciding.
- **Issues in the knowledge graph or a document.** Written by agents, with no ranking and no owner-only edit.
- **Own table, with to-dos pointing back at it.**

## Decision

- **`venture_issues`** (migration 152): a title, a short-term or long-term kind, the words of each step (what is happening and
  what is behind it; what was said; what was decided), a rank, who raised it (the owner or Curia), and a status (open, solved,
  dropped). **Never deleted**: it can be reopened, and finished ones stay listed for three months.
- **Ranked**: among a business's open issues of each kind the lowest rank is looked at first. The owner moves one up or down by
  swapping with its neighbour; a new, reopened or re-kinded issue goes last in its list.
- **`source` and `source_ref`** record what raised an issue (by hand now; the scorecard, a rock or a meeting later), so those
  steps add issues without a new shape.
- **To-dos from an issue** are manual-only tasks (ADR-086) linked to the business with the issue's id on the link row
  (`venture_task_links.issue_id`, only for to-dos, the same business). They are made through the traction store, only from an
  open issue, and show on the issue while open.
- **Escalating** hands an open issue up to the business above it, last in the same kind of list there. It is moved, not copied.
  Its to-dos stay with the business they were made in, no longer tied to the issue, because a link cannot name another
  business's issue.
- **The vision page** lists the business's open long-term issues, read-only, with a way to the issues list. Adopting a vision
  version does not yet copy them into it.
- 200 open issues per business. Owner-only routes under `/api/ventures`; no agent reaches any of it.

## Consequences

- An issue's history is kept: what was decided stays on it after it is solved.
- Escalating loses the tie between the issue and the to-dos already made for it, which is the price of keeping every link inside
  one business.
- Long-term issues on the vision are always today's, not those at the time a version was adopted.
