-- Up Migration
-- Manual-only tasks (ADR-086): tasks that belong to a business plan (a rock's tasks, a to-do) and that nothing runs on
-- its own. The backlog heartbeat, a plan frontier, a resumable continuation and every other wake skip them, and the
-- database refuses a pending or running wake for one as a last backstop. The flag is one-way: nothing clears it.
ALTER TABLE tasks ADD COLUMN manual_only boolean NOT NULL DEFAULT false;

-- A manual task has no parent and no children: closing a parent task cancels everything under it, and a plan would
-- dispatch its children as wakes.
ALTER TABLE tasks ADD CONSTRAINT tasks_manual_only_no_parent_ck CHECK (NOT manual_only OR parent_task_id IS NULL);

CREATE FUNCTION tasks_guard_manual_only() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  became_manual boolean := NEW.manual_only;
  new_parent boolean := NEW.parent_task_id IS NOT NULL;
BEGIN
  -- OLD only exists on UPDATE, so everything that reads it sits inside this branch.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.manual_only AND NOT NEW.manual_only THEN
      RAISE EXCEPTION 'a manual-only task cannot be made automatic again'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_manual_only_one_way';
    END IF;
    became_manual := NEW.manual_only AND NOT OLD.manual_only;
    new_parent := NEW.parent_task_id IS NOT NULL AND NEW.parent_task_id IS DISTINCT FROM OLD.parent_task_id;
  END IF;
  -- A task that already has subtasks cannot become manual: they would be left under a task that never runs.
  IF became_manual AND TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM tasks WHERE parent_task_id = NEW.id) THEN
    RAISE EXCEPTION 'a task with subtasks cannot be manual-only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_manual_only_no_children';
  END IF;
  -- Nor can one that has a wake waiting or running: whatever makes a task manual cancels its wakes first.
  IF became_manual AND TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM scheduled_jobs WHERE task_id = NEW.id AND status IN ('pending', 'running')
  ) THEN
    RAISE EXCEPTION 'a task with a wake waiting or running cannot be manual-only'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_manual_only_has_wake';
  END IF;
  -- No task goes under a manual one.
  IF new_parent THEN
    PERFORM 1 FROM tasks WHERE id = NEW.parent_task_id AND manual_only FOR SHARE;
    IF FOUND THEN
      RAISE EXCEPTION 'a manual-only task cannot have subtasks'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'tasks_manual_only_no_children';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tasks_guard_manual_only BEFORE INSERT OR UPDATE OF manual_only, parent_task_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION tasks_guard_manual_only();

-- The backstop: whatever path asks for a wake, a manual-only task never gets one that can run. Reading the task row
-- FOR SHARE closes the race with a task being made manual at the same moment.
CREATE FUNCTION scheduled_jobs_refuse_manual_task() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.task_id IS NOT NULL AND NEW.status IN ('pending', 'running') THEN
    PERFORM 1 FROM tasks WHERE id = NEW.task_id AND manual_only FOR SHARE;
    IF FOUND THEN
      RAISE EXCEPTION 'a manual-only task cannot be woken'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'scheduled_jobs_manual_only_task';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER scheduled_jobs_refuse_manual_task BEFORE INSERT OR UPDATE OF status, task_id ON scheduled_jobs
  FOR EACH ROW EXECUTE FUNCTION scheduled_jobs_refuse_manual_task();

-- Down Migration
DROP TRIGGER IF EXISTS scheduled_jobs_refuse_manual_task ON scheduled_jobs;
DROP FUNCTION IF EXISTS scheduled_jobs_refuse_manual_task();
DROP TRIGGER IF EXISTS tasks_guard_manual_only ON tasks;
DROP FUNCTION IF EXISTS tasks_guard_manual_only();
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_manual_only_no_parent_ck;
ALTER TABLE tasks DROP COLUMN IF EXISTS manual_only;
