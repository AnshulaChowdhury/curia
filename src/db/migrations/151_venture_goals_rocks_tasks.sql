-- Up Migration
-- Goals, rocks and the tasks under them (ADR-087). A goal is something a business means to achieve within the year; a rock
-- is a 90-day priority, often one step towards a goal. Their tasks, and a business's weekly to-dos, are ordinary Curia
-- tasks that are worked by hand (ADR-086), tied to a business by a link row. A goal or rock is dropped, never deleted.
CREATE TABLE venture_goals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id          uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  title            text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  done_definition  text NOT NULL DEFAULT '' CHECK (char_length(done_definition) <= 1000),
  owner            text NOT NULL CHECK (owner IN ('owner', 'curia')),
  -- When the goal is meant to be met, usually the end of the year it belongs to.
  target_date      date NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'missed', 'dropped')),
  position         integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- A rock or task names its goal and business together, so it can never point at another business's goal.
  UNIQUE (id, node_id)
);
CREATE INDEX venture_goals_node_idx ON venture_goals (node_id, status);

CREATE TABLE venture_rocks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id           uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  goal_id           uuid,
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  done_definition   text NOT NULL DEFAULT '' CHECK (char_length(done_definition) <= 1000),
  owner             text NOT NULL CHECK (owner IN ('owner', 'curia')),
  -- A priority for the whole business, as against one person's.
  is_company_rock   boolean NOT NULL DEFAULT false,
  -- The first day of the quarter it belongs to (the store checks it against the business's fiscal year).
  quarter_start     date NOT NULL CHECK (EXTRACT(DAY FROM quarter_start) = 1),
  due_on            date NOT NULL,
  status            text NOT NULL DEFAULT 'on_track' CHECK (status IN ('on_track', 'off_track', 'done', 'not_done', 'dropped')),
  -- The rock this one carries on, when a quarter's unfinished rock is moved to the next.
  carried_from_id   uuid REFERENCES venture_rocks (id) ON DELETE SET NULL,
  position          integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (due_on >= quarter_start),
  UNIQUE (id, node_id),
  FOREIGN KEY (goal_id, node_id) REFERENCES venture_goals (id, node_id)
);
CREATE INDEX venture_rocks_node_idx ON venture_rocks (node_id, quarter_start);
CREATE INDEX venture_rocks_goal_idx ON venture_rocks (goal_id) WHERE goal_id IS NOT NULL;

-- A task under a rock or a goal, or one of a business's own to-dos. The task itself is a row in `tasks`.
CREATE TABLE venture_task_links (
  task_id     uuid PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
  node_id     uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('rock_task', 'goal_task', 'todo')),
  rock_id     uuid,
  goal_id     uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (rock_id, node_id) REFERENCES venture_rocks (id, node_id),
  FOREIGN KEY (goal_id, node_id) REFERENCES venture_goals (id, node_id),
  CHECK (
    (kind = 'rock_task' AND rock_id IS NOT NULL AND goal_id IS NULL)
    OR (kind = 'goal_task' AND goal_id IS NOT NULL AND rock_id IS NULL)
    OR (kind = 'todo' AND rock_id IS NULL AND goal_id IS NULL)
  )
);
CREATE INDEX venture_task_links_rock_idx ON venture_task_links (rock_id) WHERE rock_id IS NOT NULL;
CREATE INDEX venture_task_links_goal_idx ON venture_task_links (goal_id) WHERE goal_id IS NOT NULL;
CREATE INDEX venture_task_links_node_idx ON venture_task_links (node_id, kind);

-- Backstop for ADR-086: nothing under a business plan may be a task that Curia runs on its own.
CREATE FUNCTION venture_task_links_require_manual() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM tasks WHERE id = NEW.task_id AND manual_only;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only a manual-only task can belong to a business plan'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'venture_task_links_manual_only';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER venture_task_links_require_manual BEFORE INSERT ON venture_task_links
  FOR EACH ROW EXECUTE FUNCTION venture_task_links_require_manual();

-- Down Migration
DROP TRIGGER IF EXISTS venture_task_links_require_manual ON venture_task_links;
DROP FUNCTION IF EXISTS venture_task_links_require_manual();
DROP TABLE IF EXISTS venture_task_links;
DROP TABLE IF EXISTS venture_rocks;
DROP TABLE IF EXISTS venture_goals;
