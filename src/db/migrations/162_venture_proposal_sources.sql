-- Up Migration
-- A proposal made from files the owner attached in the chat (a business plan, a pro forma) names them, with what each
-- is, so the card can say where its figures came from and applying it can file them to the business (ADR-097). Issues
-- a proposal raises from such files are marked as coming from an import.
ALTER TABLE venture_proposals ADD COLUMN source_files jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(source_files) = 'array' AND jsonb_array_length(source_files) <= 4);

ALTER TABLE venture_issues DROP CONSTRAINT venture_issues_source_check;
ALTER TABLE venture_issues ADD CONSTRAINT venture_issues_source_check
  CHECK (source IN ('manual', 'scorecard', 'rock', 'meeting', 'import'));

-- Down Migration
UPDATE venture_issues SET source = 'manual' WHERE source = 'import';
ALTER TABLE venture_issues DROP CONSTRAINT venture_issues_source_check;
ALTER TABLE venture_issues ADD CONSTRAINT venture_issues_source_check
  CHECK (source IN ('manual', 'scorecard', 'rock', 'meeting'));
ALTER TABLE venture_proposals DROP COLUMN IF EXISTS source_files;
