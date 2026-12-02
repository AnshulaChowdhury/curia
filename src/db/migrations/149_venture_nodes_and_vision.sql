-- Up Migration
-- Projects (ADR-085): the businesses the owner runs, nested under one another, and each one's vision. A business has no
-- end date, so there is no start or finish here, only archiving. "Venture" is the internal name because "project"
-- already means task trees, document folders and a knowledge graph node type.
CREATE TABLE venture_nodes (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id                 uuid REFERENCES venture_nodes (id) ON DELETE RESTRICT,
  name                      text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  kind                      text NOT NULL DEFAULT 'business' CHECK (kind IN ('company', 'group', 'business')),
  -- An IANA zone name; null means the instance's own timezone.
  timezone                  text CHECK (timezone IS NULL OR char_length(timezone) BETWEEN 1 AND 64),
  fiscal_year_start_month   integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  position                  integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  archived_at               timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
-- Two live siblings never share a name, and two live top-level businesses never do either.
CREATE UNIQUE INDEX venture_nodes_name_idx ON venture_nodes (parent_id, lower(name)) NULLS NOT DISTINCT WHERE archived_at IS NULL;
CREATE INDEX venture_nodes_parent_idx ON venture_nodes (parent_id);

-- Each business keeps its vision as numbered versions: at most one draft being written, at most one current (adopted)
-- version, and the older ones kept as history. An adopted version never changes.
CREATE TABLE venture_vision_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id     uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  version     integer NOT NULL CHECK (version >= 1),
  status      text NOT NULL CHECK (status IN ('draft', 'current', 'superseded')),
  content     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Counts saves, so two editors (the owner's console, later an applied proposal) cannot overwrite each other.
  revision    integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  adopted_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (node_id, version),
  CHECK ((status = 'draft') = (adopted_at IS NULL))
);
CREATE UNIQUE INDEX venture_vision_draft_idx ON venture_vision_versions (node_id) WHERE status = 'draft';
CREATE UNIQUE INDEX venture_vision_current_idx ON venture_vision_versions (node_id) WHERE status = 'current';

-- Backstop for the store's rule: only a draft's words may change. Moving current to superseded is allowed.
CREATE FUNCTION venture_vision_keep_adopted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND NEW.content IS DISTINCT FROM OLD.content THEN
    RAISE EXCEPTION 'an adopted vision version cannot be changed' USING ERRCODE = 'check_violation', CONSTRAINT = 'venture_vision_adopted_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER venture_vision_keep_adopted BEFORE UPDATE ON venture_vision_versions
  FOR EACH ROW EXECUTE FUNCTION venture_vision_keep_adopted();

-- Down Migration
DROP TRIGGER IF EXISTS venture_vision_keep_adopted ON venture_vision_versions;
DROP FUNCTION IF EXISTS venture_vision_keep_adopted();
DROP TABLE IF EXISTS venture_vision_versions;
DROP TABLE IF EXISTS venture_nodes;
