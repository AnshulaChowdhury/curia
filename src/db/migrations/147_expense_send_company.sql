-- Up Migration
-- The QuickBooks company an entry was sent to (ADR-077). Entry ids mean nothing in another company, so Curia acts on a
-- send only while connected to the company it was made in. Null for sends made before this was recorded: the first time
-- one is found in QuickBooks, the company it was found in is noted.
ALTER TABLE expense_sends ADD COLUMN company_id text;

-- Down Migration
ALTER TABLE expense_sends DROP COLUMN IF EXISTS company_id;
