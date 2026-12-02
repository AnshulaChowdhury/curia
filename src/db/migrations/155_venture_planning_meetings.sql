-- Up Migration
-- Quarterly and yearly planning meetings (ADR-091) use the same table as the weekly one. A planning meeting looks back at a
-- quarter (`quarter_start`, the first day of the quarter being reviewed) and forward to the next, and records how the owner
-- rates six parts of the business (`health`, 1 to 5 each) before it closes.
ALTER TABLE venture_meetings ADD COLUMN quarter_start date;
ALTER TABLE venture_meetings ADD COLUMN health jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Only a planning meeting looks at a quarter.
ALTER TABLE venture_meetings ADD CONSTRAINT venture_meetings_quarter_ck CHECK ((kind = 'weekly') = (quarter_start IS NULL));

-- Down Migration
ALTER TABLE venture_meetings DROP CONSTRAINT IF EXISTS venture_meetings_quarter_ck;
ALTER TABLE venture_meetings DROP COLUMN IF EXISTS health;
ALTER TABLE venture_meetings DROP COLUMN IF EXISTS quarter_start;
