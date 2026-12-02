-- Up Migration
-- A business's weekly scorecard (ADR-089): a handful of numbers watched every week, each with a target, an owner and a
-- week-by-week record. Numbers are typed in for now; a measurable may instead add up the same measurable of the businesses
-- under it (a roll-up). A week with no number is missing, never zero. Measurables are archived, never deleted.
CREATE TABLE venture_measurables (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id      uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  unit         text NOT NULL CHECK (unit IN ('currency', 'count', 'percent', 'hours', 'number')),
  -- An ISO currency code, for a currency measurable and no other.
  currency     text CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  -- What good looks like: at least, at most, or between the target and the high target.
  direction    text NOT NULL DEFAULT 'at_least' CHECK (direction IN ('at_least', 'at_most', 'between')),
  target       numeric(18, 4),
  target_high  numeric(18, 4),
  owner        text NOT NULL CHECK (owner IN ('owner', 'curia')),
  -- Whether adding it to the same measurable of another business means anything (a count does, a percentage does not).
  summable     boolean NOT NULL DEFAULT false,
  -- How weeks combine into a quarter or a year.
  time_agg     text NOT NULL DEFAULT 'sum' CHECK (time_agg IN ('sum', 'last', 'avg')),
  source_kind  text NOT NULL DEFAULT 'manual' CHECK (source_kind IN ('manual', 'rollup')),
  position     integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  archived_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((unit = 'currency') = (currency IS NOT NULL)),
  CHECK (direction <> 'between' OR target IS NULL OR (target_high IS NOT NULL AND target_high >= target)),
  CHECK (source_kind = 'manual' OR summable),
  UNIQUE (id, node_id)
);
CREATE UNIQUE INDEX venture_measurables_name_idx ON venture_measurables (node_id, lower(name)) WHERE archived_at IS NULL;

-- Which measurables a roll-up adds up. The store keeps them to businesses under the roll-up's own, of the same unit.
CREATE TABLE venture_rollup_members (
  parent_id  uuid NOT NULL REFERENCES venture_measurables (id) ON DELETE CASCADE,
  child_id   uuid NOT NULL REFERENCES venture_measurables (id) ON DELETE CASCADE,
  PRIMARY KEY (parent_id, child_id),
  CHECK (parent_id <> child_id)
);
CREATE INDEX venture_rollup_members_child_idx ON venture_rollup_members (child_id);

-- One number per measurable per week. A week starts on a Monday (`period_start`). A number is typed in (`override_value`);
-- clearing it leaves the week missing. The target in force when it was entered is kept, so a later change of target does
-- not repaint history.
CREATE TABLE venture_metric_values (
  measurable_id    uuid NOT NULL REFERENCES venture_measurables (id) ON DELETE CASCADE,
  period_start     date NOT NULL CHECK (EXTRACT(ISODOW FROM period_start) = 1),
  override_value   numeric(18, 4),
  overridden_at    timestamptz,
  target_snapshot  jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (measurable_id, period_start)
);

-- Down Migration
DROP TABLE IF EXISTS venture_metric_values;
DROP TABLE IF EXISTS venture_rollup_members;
DROP TABLE IF EXISTS venture_measurables;
