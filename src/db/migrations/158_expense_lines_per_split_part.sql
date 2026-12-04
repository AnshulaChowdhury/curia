-- Up Migration
-- A split transaction (ADR-093) can be partly a company expense: each part in a company-expense category becomes its own
-- report line (ADR-094). A line is now one transaction's whole amount (part_category_id NULL, as before) or one part of a
-- split transaction, named by the part's category, which a split holds once.
ALTER TABLE expense_report_lines ADD COLUMN part_category_id uuid;   -- no key: a submitted line keeps it
ALTER TABLE expense_report_lines ADD CONSTRAINT expense_line_part_category CHECK (part_category_id IS NULL OR part_category_id = category_id);
ALTER TABLE expense_report_lines DROP CONSTRAINT expense_line_one_report;
CREATE UNIQUE INDEX expense_line_one_report ON expense_report_lines
  (transaction_id, COALESCE(part_category_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- Down Migration
-- Part lines cannot go back to one line per transaction: draft ones are rebuilt from the budget; submitted ones block this.
DELETE FROM expense_report_lines line USING expense_reports r WHERE r.id = line.report_id AND r.status = 'draft' AND line.part_category_id IS NOT NULL;
DROP INDEX IF EXISTS expense_line_one_report;
ALTER TABLE expense_report_lines ADD CONSTRAINT expense_line_one_report UNIQUE (transaction_id);
ALTER TABLE expense_report_lines DROP CONSTRAINT IF EXISTS expense_line_part_category;
ALTER TABLE expense_report_lines DROP COLUMN IF EXISTS part_category_id;
