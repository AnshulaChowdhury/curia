# ADR-086: Tasks in a business plan are worked by hand

Date: 2026-12-01
Status: Accepted

## Context

The Projects page (ADR-085) will hold goals, 90-day priorities and to-dos for each business, and those carry tasks. Curia's
tasks run themselves: the backlog heartbeat wakes any open task that belongs to Curia and has sat for a few hours; a plan
dispatches its unblocked steps; a resumable task wakes itself again; `task-create` and `task-update` set wake times; and a
past due date makes `task-create` wake a task at once. A rock's task is the owner's plan, so none of that should start it. The
owner has chosen that the assistant proposes and the owner applies (as for the budget), not that Curia works plan tasks
unasked.

Alternatives:

- **Make a rock a parent task and its work subtasks.** Closing a parent cancels everything under it, so ending a quarter
  would cancel the work, and a Curia-owned parent is heartbeat-eligible.
- **Give plan tasks to the owner (`owner = 'ceo'`) and rely on that.** The heartbeat skips them, but a wake time, a plan step
  or a reply to a task question still reaches them, and it hides the real assignee when work is Curia's share.
- **A manual-only flag on the task**, checked wherever a wake can start, with the database as a backstop.

## Decision

- **`tasks.manual_only`** (migration 150). It is one-way: nothing sets it back. The assignee stays honest in `owner`
  (the owner's own, or Curia's share); the flag alone stops anything starting the task.
- **`TaskRepo.createManualTask`** creates one: ceo-sourced, no parent, no blocker, no wake. Ordinary `createTask` and the
  console's create route never set the flag.
- **Every way a wake starts is closed.** `SchedulerService.enqueueTaskWake`, which the heartbeat, plan frontier, resumable
  continuation and meetings all use, refuses a manual-only task. The heartbeat query leaves it out. `updateTask` refuses a
  wake time, `reopenTask` brings back no wake, plan and continuation eligibility and child dispatch say no, and neither
  `task-create` nor `plan` will put a subtask under one. Sent mail never completes one (the sent-mail observer leaves it
  out and the completion step re-checks), and the briefing's count of what Curia is handling does not include it.
- **The database refuses what code gets wrong.** A trigger on `scheduled_jobs` rejects a pending or running job for a
  manual-only task; another rejects a subtask under one, making a task with subtasks or a waiting wake manual, and clearing
  the flag. A check refuses a manual-only task with a parent.
- **Plain updates are unchanged**: a note, a status, a due date or a priority can still be set on one. Whether an agent may
  change a plan task at all is decided with the assistant that proposes changes.

## Consequences

- Putting a task in a business plan means cancelling its wakes first; the database will not let it become manual while one
  is waiting or running.
- A task cannot be taken out of a plan and handed back to the heartbeat. A copy can be made as an ordinary task.
- A Curia-assigned task waits until the owner asks for it in a chat. Nothing in this step lets Curia pick it up on its own.
- Any new way to wake a task must go through `enqueueTaskWake`, or check `manualOnly` itself; the trigger turns a miss into
  an error rather than a silent run.
