-- Up Migration
-- A personal project (ADR-098): a project that is not a business. It keeps only a weekly scorecard, issues, to-dos and
-- files (no vision, goals, rocks or meetings), and it stands on its own: it has no parent and holds no other projects.
-- The stores enforce what it keeps; this widens the kinds a node can be.
ALTER TABLE venture_nodes DROP CONSTRAINT venture_nodes_kind_check;
ALTER TABLE venture_nodes ADD CONSTRAINT venture_nodes_kind_check CHECK (kind IN ('company', 'group', 'business', 'personal'));
-- A personal project is never placed under another node.
ALTER TABLE venture_nodes ADD CONSTRAINT venture_nodes_personal_top_level CHECK (kind <> 'personal' OR parent_id IS NULL);

-- Down Migration
ALTER TABLE venture_nodes DROP CONSTRAINT IF EXISTS venture_nodes_personal_top_level;
UPDATE venture_nodes SET kind = 'business' WHERE kind = 'personal';
ALTER TABLE venture_nodes DROP CONSTRAINT venture_nodes_kind_check;
ALTER TABLE venture_nodes ADD CONSTRAINT venture_nodes_kind_check CHECK (kind IN ('company', 'group', 'business'));
