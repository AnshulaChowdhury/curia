-- Up Migration
-- A business's regular meetings (ADR-090). The weekly one walks the plan in a fixed order: check-in, scorecard, rocks,
-- headlines, to-dos, issues, wrap-up. The page keeps short notes for each part while the meeting is open; closing it records
-- the owner's rating and a snapshot of where things stood, so a later look back shows what each meeting saw. Quarterly and
-- yearly meetings (the planning step) use the same table. A meeting is closed, never edited afterwards.
CREATE TABLE venture_meetings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id     uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'weekly' CHECK (kind IN ('weekly', 'quarterly', 'annual')),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  -- The day it was held, in the business's timezone.
  held_on     date NOT NULL,
  -- Short plain-text notes, one per part of the agenda.
  notes       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- How the owner rated the meeting, 1 to 10. Required to close it.
  rating      integer CHECK (rating BETWEEN 1 AND 10),
  -- What the plan looked like when it closed: the scorecard, the rocks, how many to-dos got done, what issues moved.
  snapshot    jsonb,
  started_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  CHECK (status = 'open' OR (rating IS NOT NULL AND snapshot IS NOT NULL))
);
-- At most one meeting of each kind is open in a business at a time.
CREATE UNIQUE INDEX venture_meetings_open_idx ON venture_meetings (node_id, kind) WHERE status = 'open';
CREATE INDEX venture_meetings_node_idx ON venture_meetings (node_id, kind, held_on DESC);

-- A closed meeting never changes: it is the record of what was seen and said.
CREATE FUNCTION venture_meetings_keep_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'a closed meeting cannot be changed' USING ERRCODE = 'check_violation', CONSTRAINT = 'venture_meetings_closed_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER venture_meetings_keep_closed BEFORE UPDATE ON venture_meetings
  FOR EACH ROW EXECUTE FUNCTION venture_meetings_keep_closed();

-- Down Migration
DROP TRIGGER IF EXISTS venture_meetings_keep_closed ON venture_meetings;
DROP FUNCTION IF EXISTS venture_meetings_keep_closed();
DROP TABLE IF EXISTS venture_meetings;
