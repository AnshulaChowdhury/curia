# ADR-087: Goals, rocks and their tasks are the business's own records

Date: 2026-12-02
Status: Accepted

## Context

Each business on the Projects page (ADR-085) needs goals for the year, 90-day priorities (rocks) that move those goals,
and the tasks under both, plus a short list of to-dos for the week. Curia already has tasks, parent tasks and a plan
primitive, so the question is how far to reuse them.

Alternatives:

- **A rock as a parent task, its work as subtasks.** Closing a parent cancels everything under it, so ending a quarter would
  cancel the work, and a rock would sit in the task system's idea of a project, which has an owner and runs on its own.
- **Tasks only, tagged.** No place for a rock's quarter, its goal, its "done" description or its status, and nothing to stop a
  tag drifting.
- **Own tables for goals and rocks, ordinary manual-only tasks for the work** (ADR-086), tied to the business by a link.

## Decision

- **`venture_goals`** and **`venture_rocks`** (migration 151). A goal has an owner (the owner, or Curia), a target date, a
  description of done and a status (open, done, missed, dropped). A rock has the same, a quarter, a due day inside it, an
  optional goal, a flag for a priority of the whole business, a status (on track, off track, done, not done, dropped) and a
  slot for the rock it carries on from. **Neither is ever deleted**: they are marked, so a quarter can be looked back on.
- **Quarters follow the business's fiscal year.** They are counted from the month it starts, so a year starting in April has
  quarters starting in April, July, October and January. A rock belongs to one quarter and stays there; a rock that carries
  on is made again in the next. Dates are plain `YYYY-MM-DD`, summed on year and month, so no timezone moves a day.
- **Tasks are `tasks` rows, always manual-only.** `venture_task_links` ties one to a rock, a goal or the business's to-dos;
  the row is made in the same transaction as its link (`TaskRepo.createManualTask`, announced once committed), and a database
  trigger refuses a link to a task that is not manual-only. A task has no parent, and a rock is not a task, so nothing here
  can cancel the work or wake it. Deleting a task from the Tasks page drops its link.
- **To-dos** are linked tasks with no rock or goal, due in a week unless a day is given; the last month's finished ones stay
  listed.
- **Owner or Curia, never automatic.** A task's owner is the owner's or Curia's share; the share is only a label: Curia works
  it when the owner asks in a chat. A task is changed from the plan pages: its words, owner and day; done, reopened or put
  away. Cancelled is final and a finished task can only be reopened.
- **Limits**: 60 open goals per business, 40 rocks per quarter, 100 tasks under a rock or goal, 300 open to-dos.
- The pages show a parent business its children's rocks for the quarter, read-only.
- Owner-only routes under `/api/ventures`, session auth; no agent reaches any of it.

## Consequences

- Ending a quarter changes statuses only; nothing is cancelled and nothing is lost.
- A task outside the plan cannot be brought in yet. Linking an existing task needs its wakes cancelled first and is left to a
  later step.
- Rocks made again each quarter are separate rows; the carried-from link records the chain for the planning step.
- A business's fiscal year decides its quarters, so changing it later leaves existing rocks in the quarters they were made in.
