-- Up Migration
-- Automatic numbers for the scorecard (ADR-092). A data source is a connection to somewhere numbers can be read from (for now
-- QuickBooks, one company). A run reads a trailing window of weeks from a source and writes what it found beside what the owner
-- typed; the owner's number always wins. A measurable may be pulled from a source: it names the source, a measure it offers and
-- the parameters that pick the part of the books it means (a location, a class).
CREATE TABLE venture_metric_sources (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                  text NOT NULL CHECK (kind IN ('quickbooks')),
  name                  text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  enabled               boolean NOT NULL DEFAULT true,
  -- Kept for the connector's own use between runs; never a secret.
  config                jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_success_at       timestamptz,
  last_error            text CHECK (last_error IS NULL OR char_length(last_error) <= 600),
  consecutive_failures  integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  -- When the next scheduled run is due; a failure pushes it back, a success sets it a day on.
  next_attempt_at       timestamptz NOT NULL DEFAULT now(),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- Curia has one QuickBooks company, so one QuickBooks source.
CREATE UNIQUE INDEX venture_metric_sources_one_quickbooks_idx ON venture_metric_sources (kind) WHERE kind = 'quickbooks';

CREATE TABLE venture_metric_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id       uuid NOT NULL REFERENCES venture_metric_sources (id) ON DELETE CASCADE,
  trigger         text NOT NULL CHECK (trigger IN ('schedule', 'manual', 'backfill')),
  status          text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed', 'expired')),
  -- The first and last Monday of the weeks it read.
  window_start    date,
  window_end      date,
  started_at      timestamptz NOT NULL DEFAULT now(),
  -- Moved on as it works, so a run that died can be told from one that is slow.
  heartbeat_at    timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  measurables     integer NOT NULL DEFAULT 0,
  points_written  integer NOT NULL DEFAULT 0,
  error           text CHECK (error IS NULL OR char_length(error) <= 600)
);
-- At most one run of a source is working at a time.
CREATE UNIQUE INDEX venture_metric_runs_one_running_idx ON venture_metric_runs (source_id) WHERE status = 'running';
CREATE INDEX venture_metric_runs_source_idx ON venture_metric_runs (source_id, started_at DESC);

-- A measurable pulled from a source.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'venture_measurables'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%source_kind%' LOOP
    EXECUTE format('ALTER TABLE venture_measurables DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE venture_measurables ADD COLUMN source_id uuid REFERENCES venture_metric_sources (id) ON DELETE RESTRICT;
ALTER TABLE venture_measurables ADD COLUMN measure_key text CHECK (measure_key IS NULL OR char_length(measure_key) BETWEEN 1 AND 60);
ALTER TABLE venture_measurables ADD COLUMN params jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE venture_measurables ADD CONSTRAINT venture_measurables_source_kind_ck CHECK (source_kind IN ('manual', 'rollup', 'connector'));
-- A roll-up must be addable to others; a measurable pulled from a source names its source and measure, and no other does.
ALTER TABLE venture_measurables ADD CONSTRAINT venture_measurables_rollup_summable_ck CHECK (source_kind <> 'rollup' OR summable);
ALTER TABLE venture_measurables ADD CONSTRAINT venture_measurables_connector_ck CHECK ((source_kind = 'connector') = (source_id IS NOT NULL AND measure_key IS NOT NULL));
CREATE INDEX venture_measurables_source_idx ON venture_measurables (source_id) WHERE source_id IS NOT NULL;

-- What a run found, beside what the owner typed (`override_value`). The owner's number wins; clearing it brings this back.
ALTER TABLE venture_metric_values ADD COLUMN value numeric(18, 4);
-- ok: a full week. partial: the week is not over. missing: the source answered but had no number.
ALTER TABLE venture_metric_values ADD COLUMN state text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'partial', 'missing'));
-- Late entries can still change a recent week.
ALTER TABLE venture_metric_values ADD COLUMN provisional boolean NOT NULL DEFAULT false;
ALTER TABLE venture_metric_values ADD COLUMN computed_at timestamptz;
ALTER TABLE venture_metric_values ADD COLUMN run_id uuid REFERENCES venture_metric_runs (id) ON DELETE SET NULL;

-- Down Migration
ALTER TABLE venture_metric_values DROP COLUMN IF EXISTS run_id;
ALTER TABLE venture_metric_values DROP COLUMN IF EXISTS computed_at;
ALTER TABLE venture_metric_values DROP COLUMN IF EXISTS provisional;
ALTER TABLE venture_metric_values DROP COLUMN IF EXISTS state;
ALTER TABLE venture_metric_values DROP COLUMN IF EXISTS value;
DROP INDEX IF EXISTS venture_measurables_source_idx;
ALTER TABLE venture_measurables DROP CONSTRAINT IF EXISTS venture_measurables_connector_ck;
ALTER TABLE venture_measurables DROP CONSTRAINT IF EXISTS venture_measurables_rollup_summable_ck;
ALTER TABLE venture_measurables DROP CONSTRAINT IF EXISTS venture_measurables_source_kind_ck;
DELETE FROM venture_measurables WHERE source_kind = 'connector';
ALTER TABLE venture_measurables DROP COLUMN IF EXISTS params;
ALTER TABLE venture_measurables DROP COLUMN IF EXISTS measure_key;
ALTER TABLE venture_measurables DROP COLUMN IF EXISTS source_id;
ALTER TABLE venture_measurables ADD CONSTRAINT venture_measurables_source_kind_check CHECK (source_kind IN ('manual', 'rollup'));
ALTER TABLE venture_measurables ADD CONSTRAINT venture_measurables_check2 CHECK (source_kind = 'manual' OR summable);
DROP TABLE IF EXISTS venture_metric_runs;
DROP TABLE IF EXISTS venture_metric_sources;
