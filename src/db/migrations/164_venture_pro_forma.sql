-- Up Migration
-- A business's pro forma (ADR-099): the assumptions its three statements are built from, kept as numbered versions like
-- the vision: at most one draft being written, at most one current (adopted) version, older ones kept as history, and an
-- adopted version never changes. The statements themselves are worked out from the assumptions whenever they are read.
-- `targets` are the totals of an uploaded pro forma the assumptions were read from, each with its cell, so the model
-- can be checked against it. A personal project keeps no pro forma; the store refuses one.
CREATE TABLE venture_pro_forma_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  version      integer NOT NULL CHECK (version >= 1),
  status       text NOT NULL CHECK (status IN ('draft', 'current', 'superseded')),
  assumptions  jsonb NOT NULL,
  targets      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(targets) = 'array'),
  -- Where the assumptions came from, for the page: typed in, or read from a file by the Project Manager.
  origin       text NOT NULL DEFAULT 'typed' CHECK (char_length(origin) BETWEEN 1 AND 300),
  revision     integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  adopted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (node_id, version),
  CHECK ((status = 'draft') = (adopted_at IS NULL))
);
CREATE UNIQUE INDEX venture_pro_forma_draft_idx ON venture_pro_forma_versions (node_id) WHERE status = 'draft';
CREATE UNIQUE INDEX venture_pro_forma_current_idx ON venture_pro_forma_versions (node_id) WHERE status = 'current';

-- Backstop for the store's rule: only a draft's assumptions may change.
CREATE FUNCTION venture_pro_forma_keep_adopted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.assumptions IS DISTINCT FROM OLD.assumptions OR NEW.targets IS DISTINCT FROM OLD.targets) THEN
    RAISE EXCEPTION 'an adopted pro forma version cannot be changed' USING ERRCODE = 'check_violation', CONSTRAINT = 'venture_pro_forma_adopted_immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER venture_pro_forma_keep_adopted BEFORE UPDATE ON venture_pro_forma_versions
  FOR EACH ROW EXECUTE FUNCTION venture_pro_forma_keep_adopted();

-- Down Migration
DROP TRIGGER IF EXISTS venture_pro_forma_keep_adopted ON venture_pro_forma_versions;
DROP FUNCTION IF EXISTS venture_pro_forma_keep_adopted();
DROP TABLE IF EXISTS venture_pro_forma_versions;
