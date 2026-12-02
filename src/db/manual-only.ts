// manual-only.ts — what the task layer says when something tries to wake, run or hang work under a manual-only task
// (ADR-086). A manual-only task belongs to a business plan: the owner works it, or asks for Curia's help in a chat.
// Nothing starts it on its own, so every automatic path stops here. The database refuses the same thing as a backstop
// (migration 150), but a caller should meet this error first and never the constraint.

export const MANUAL_ONLY_MESSAGE =
  'This task belongs to a business plan and is worked by hand. It cannot be scheduled, woken or given subtasks. '
  + 'Change it from the Projects page, or ask the owner.';

export class ManualOnlyTaskError extends Error {
  readonly taskId: string;
  constructor(taskId: string, message = MANUAL_ONLY_MESSAGE) {
    super(message);
    this.name = 'ManualOnlyTaskError';
    this.taskId = taskId;
  }
}

/** True for the database's refusal of a wake for a manual-only task, the backstop behind {@link ManualOnlyTaskError}. */
export function isManualOnlyViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { constraint?: unknown };
  return e.constraint === 'scheduled_jobs_manual_only_task' || e.constraint === 'tasks_manual_only_no_children';
}
