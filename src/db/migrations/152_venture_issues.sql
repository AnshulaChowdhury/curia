-- Up Migration
-- A business's issues list (ADR-088): problems and chances to be worked through in three steps (identify, discuss, solve),
-- short-term ones for the weeks ahead and long-term ones kept for later. An issue is solved or dropped, never deleted. A
-- to-do made from an issue is an ordinary manual-only task (ADR-086) that points back at it.
CREATE TABLE venture_issues (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  horizon      text NOT NULL CHECK (horizon IN ('short_term', 'long_term')),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- Identify: what the issue is, and what is really behind it.
  detail       text NOT NULL DEFAULT '' CHECK (char_length(detail) <= 2000),
  root_cause   text NOT NULL DEFAULT '' CHECK (char_length(root_cause) <= 1000),
  -- Discuss: what was said. Solve: what was decided.
  discussion   text NOT NULL DEFAULT '' CHECK (char_length(discussion) <= 2000),
  solution     text NOT NULL DEFAULT '' CHECK (char_length(solution) <= 1000),
  -- Where it stands in the list: the lowest is looked at first.
  rank         integer NOT NULL DEFAULT 0 CHECK (rank >= 0),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'solved', 'dropped')),
  raised_by    text NOT NULL CHECK (raised_by IN ('owner', 'curia')),
  -- What raised it, so a later step can add the ones the scorecard or a meeting raises.
  source       text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'scorecard', 'rock', 'meeting')),
  source_ref   text CHECK (source_ref IS NULL OR char_length(source_ref) <= 200),
  solved_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- A to-do names its issue and business together, so it can never point at another business's issue.
  UNIQUE (id, node_id),
  CHECK ((status = 'solved') = (solved_at IS NOT NULL))
);
CREATE INDEX venture_issues_node_idx ON venture_issues (node_id, status, horizon, rank);

-- A to-do may come from an issue.
ALTER TABLE venture_task_links ADD COLUMN issue_id uuid;
ALTER TABLE venture_task_links ADD CONSTRAINT venture_task_links_issue_fk
  FOREIGN KEY (issue_id, node_id) REFERENCES venture_issues (id, node_id);
ALTER TABLE venture_task_links ADD CONSTRAINT venture_task_links_issue_only_todo CHECK (issue_id IS NULL OR kind = 'todo');
CREATE INDEX venture_task_links_issue_idx ON venture_task_links (issue_id) WHERE issue_id IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS venture_task_links_issue_idx;
ALTER TABLE venture_task_links DROP CONSTRAINT IF EXISTS venture_task_links_issue_only_todo;
ALTER TABLE venture_task_links DROP CONSTRAINT IF EXISTS venture_task_links_issue_fk;
ALTER TABLE venture_task_links DROP COLUMN IF EXISTS issue_id;
DROP TABLE IF EXISTS venture_issues;
