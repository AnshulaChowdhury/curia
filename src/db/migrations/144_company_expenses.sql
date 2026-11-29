-- Up Migration
-- Company expenses the owner paid personally (ADR-076). Curia builds an expense report for each period, QuickBooks
-- location and account label from the budget categories marked as company expenses, and tracks how much of each report
-- the company has paid back. Owner-only data; amounts are integer cents.

-- How often reports are made, and the first day they cover. One row.
CREATE TABLE expense_settings (
  id          smallint PRIMARY KEY CHECK (id = 1),
  frequency   text NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'monthly', 'quarterly')),
  start_date  date NOT NULL
);

-- A row marks a budget category as a company expense, with how QuickBooks should book it.
CREATE TABLE expense_category_settings (
  category_id    uuid PRIMARY KEY REFERENCES budget_categories (id) ON DELETE CASCADE,
  location_id    text, location_name text,
  class_id       text, class_name    text,
  account_id     text, account_name  text,
  tax_code_id    text, tax_code_name text,
  CHECK ((location_id IS NULL) = (location_name IS NULL)),
  CHECK ((class_id IS NULL) = (class_name IS NULL)),
  CHECK ((account_id IS NULL) = (account_name IS NULL)),
  CHECK ((tax_code_id IS NULL) = (tax_code_name IS NULL))
);

-- The QuickBooks vendor repaid for expenses on accounts carrying a label.
CREATE TABLE expense_label_vendors (
  label_id     uuid PRIMARY KEY REFERENCES budget_labels (id) ON DELETE CASCADE,
  vendor_id    text NOT NULL,
  vendor_name  text NOT NULL
);

CREATE TABLE expense_reports (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number         integer GENERATED ALWAYS AS IDENTITY UNIQUE,
  period_start   date NOT NULL,
  period_end     date NOT NULL CHECK (period_end >= period_start),
  location_id    text NOT NULL,
  location_name  text NOT NULL,
  label_id       uuid,                      -- the accounts' label; deliberately no key: a submitted report keeps it
  label_name     text,
  vendor_id      text, vendor_name text,    -- a draft's own payee, instead of its label's
  bill_date      date,                      -- a draft's own date, instead of the latest expense date
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted')),
  -- Fixed when the report is submitted.
  submitted_vendor_id    text,
  submitted_vendor_name  text,
  submitted_bill_date    date,
  submitted_at   timestamptz,
  total_cents    bigint NOT NULL DEFAULT 0,                              -- kept by trigger
  paid_cents     bigint NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),      -- kept by trigger
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((vendor_id IS NULL) = (vendor_name IS NULL)),
  CONSTRAINT expense_report_paid_needs_submitted CHECK (status = 'submitted' OR paid_cents = 0),
  CONSTRAINT expense_report_submittable CHECK (status = 'draft'
    OR (submitted_vendor_id IS NOT NULL AND submitted_vendor_name IS NOT NULL AND submitted_bill_date IS NOT NULL AND total_cents > 0)),
  CONSTRAINT expense_report_paid_within_total CHECK (status = 'draft' OR paid_cents <= total_cents)
);
CREATE UNIQUE INDEX expense_reports_one_draft ON expense_reports
  (period_start, period_end, location_id, COALESCE(label_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status = 'draft';

CREATE TABLE expense_report_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id       uuid NOT NULL REFERENCES expense_reports (id) ON DELETE CASCADE,
  transaction_id  uuid NOT NULL REFERENCES budget_transactions (id) ON DELETE RESTRICT,
  -- The line's own copy of the transaction. `amount_cents` is what is owed: money out is positive, a refund negative.
  txn_date        date NOT NULL,
  account         text NOT NULL,
  payee           text NOT NULL,
  description     text NOT NULL,
  amount_cents    integer NOT NULL CHECK (amount_cents <> 0),
  category_id     uuid NOT NULL,
  category_name   text NOT NULL,
  -- The owner's choices for this line, instead of the category's.
  account_id      text, account_name  text,
  tax_code_id     text, tax_code_name text,
  class_id        text, class_name    text,
  submitted_refs  jsonb,                    -- what the line was submitted with
  memo            text NOT NULL DEFAULT '' CHECK (char_length(memo) <= 500),
  receipt_kept    boolean NOT NULL DEFAULT false,
  not_before      date,                     -- moved to a later report: no earlier period than the one holding this day
  CONSTRAINT expense_line_one_report UNIQUE (transaction_id),
  CHECK ((account_id IS NULL) = (account_name IS NULL)),
  CHECK ((tax_code_id IS NULL) = (tax_code_name IS NULL)),
  CHECK ((class_id IS NULL) = (class_name IS NULL))
);
CREATE INDEX expense_report_lines_report ON expense_report_lines (report_id);

-- Transactions the owner left off: no report picks them up until they are restored.
CREATE TABLE expense_exclusions (
  transaction_id  uuid PRIMARY KEY REFERENCES budget_transactions (id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- A Company Books bank row applied to one or more reports. It exists only while something is applied, and while it does
-- the row is held back from the books agent.
CREATE TABLE expense_bank_payments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id       text NOT NULL,             -- no key: Curia's own record of the row
  row_id         text NOT NULL,
  fitid          text,                      -- the bank's transaction id, when the file had one
  account        text NOT NULL,
  txn_date       date NOT NULL,
  description    text NOT NULL,
  amount_cents   bigint NOT NULL CHECK (amount_cents > 0),
  booked_note    text,                      -- set when QuickBooks may already hold it
  applied_cents  bigint NOT NULL DEFAULT 0, -- kept by trigger
  CONSTRAINT expense_bank_within_amount CHECK (applied_cents BETWEEN 0 AND amount_cents),
  UNIQUE (batch_id, row_id)
);
CREATE UNIQUE INDEX expense_bank_payments_fitid ON expense_bank_payments (account, fitid, amount_cents) WHERE fitid IS NOT NULL;

CREATE TABLE expense_payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id        uuid NOT NULL REFERENCES expense_reports (id) ON DELETE RESTRICT,
  bank_payment_id  uuid REFERENCES expense_bank_payments (id) ON DELETE RESTRICT,   -- null: entered by hand
  amount_cents     bigint NOT NULL CHECK (amount_cents > 0),
  paid_on          date NOT NULL,
  note             text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX expense_payments_once ON expense_payments (report_id, bank_payment_id) WHERE bank_payment_id IS NOT NULL;
CREATE INDEX expense_payments_report ON expense_payments (report_id);

-- When a row was last handed to the books agent. Rows already decided or reported on have been.
ALTER TABLE books_batch_rows ADD COLUMN offered_at timestamptz;
UPDATE books_batch_rows SET offered_at = COALESCE(decided_at, now()) WHERE decision = 'approved' OR result IS NOT NULL;

-- A submitted report's lines are fixed, apart from the receipt tick. Enforced here so that every writer obeys it; the
-- row lock makes a change wait for a submission in progress and then see it.
CREATE FUNCTION expense_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  state text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    -- No row when the report itself is being deleted, which only a draft allows.
    SELECT status INTO state FROM expense_reports WHERE id = OLD.report_id FOR UPDATE;
    IF state = 'submitted' THEN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'That report is submitted' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_report_locked';
      ELSIF (to_jsonb(NEW) - 'receipt_kept') IS DISTINCT FROM (to_jsonb(OLD) - 'receipt_kept') THEN
        RAISE EXCEPTION 'That report is submitted' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_report_locked';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'INSERT' OR NEW.report_id IS DISTINCT FROM OLD.report_id THEN
    SELECT status INTO state FROM expense_reports WHERE id = NEW.report_id FOR UPDATE;
    IF state = 'submitted' THEN
      RAISE EXCEPTION 'That report is submitted' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_report_locked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER expense_report_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON expense_report_lines
  FOR EACH ROW EXECUTE FUNCTION expense_line_guard();

CREATE FUNCTION expense_line_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.report_id = OLD.report_id AND NEW.amount_cents = OLD.amount_cents THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    UPDATE expense_reports SET total_cents = total_cents - OLD.amount_cents WHERE id = OLD.report_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    UPDATE expense_reports SET total_cents = total_cents + NEW.amount_cents WHERE id = NEW.report_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER expense_report_lines_total AFTER INSERT OR UPDATE OR DELETE ON expense_report_lines
  FOR EACH ROW EXECUTE FUNCTION expense_line_total();

CREATE FUNCTION expense_report_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'That report is submitted' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_report_locked';
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER expense_reports_keep BEFORE DELETE ON expense_reports FOR EACH ROW EXECUTE FUNCTION expense_report_keep();

-- Totals paid and applied follow the payments. The relative updates lock their rows, so the CHECKs above hold when two
-- payments arrive at once. A payment is never edited: it is removed and entered again.
CREATE FUNCTION expense_payment_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'A payment cannot be changed' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_payment_fixed';
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE expense_reports SET paid_cents = paid_cents + NEW.amount_cents WHERE id = NEW.report_id;
    UPDATE expense_bank_payments SET applied_cents = applied_cents + NEW.amount_cents WHERE id = NEW.bank_payment_id;
    RETURN NEW;
  END IF;
  UPDATE expense_reports SET paid_cents = paid_cents - OLD.amount_cents WHERE id = OLD.report_id;
  UPDATE expense_bank_payments SET applied_cents = applied_cents - OLD.amount_cents WHERE id = OLD.bank_payment_id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER expense_payments_totals BEFORE INSERT OR UPDATE OR DELETE ON expense_payments
  FOR EACH ROW EXECUTE FUNCTION expense_payment_totals();

-- A bank row's amount in cents; null when it is not a plain number. The only reading of those amounts.
CREATE FUNCTION books_row_cents(value text) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN replace(value, ',', '') ~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
              THEN round(replace(value, ',', '')::numeric * 100)::bigint END
$$;

-- Whether a batch row is a payment already applied to an expense report: that row, or the same bank transaction (account,
-- bank id and amount) pushed again in another batch, where it has another row id.
CREATE FUNCTION books_row_held(batch text, row_key text, data jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM expense_bank_payments p
    WHERE (p.batch_id = batch AND p.row_id = row_key)
       OR (p.fitid IS NOT NULL AND p.account = data ->> 'account' AND p.fitid = data ->> 'fitid'
           AND p.amount_cents = -books_row_cents(data ->> 'amount')))
$$;

-- Down Migration
DROP FUNCTION IF EXISTS books_row_held(text, text, jsonb);
DROP FUNCTION IF EXISTS books_row_cents(text);
ALTER TABLE books_batch_rows DROP COLUMN IF EXISTS offered_at;
DROP TABLE IF EXISTS expense_payments;
DROP TABLE IF EXISTS expense_bank_payments;
DROP TABLE IF EXISTS expense_exclusions;
DROP TABLE IF EXISTS expense_report_lines;
DROP TABLE IF EXISTS expense_reports;
DROP TABLE IF EXISTS expense_label_vendors;
DROP TABLE IF EXISTS expense_category_settings;
DROP TABLE IF EXISTS expense_settings;
DROP FUNCTION IF EXISTS expense_line_guard();
DROP FUNCTION IF EXISTS expense_line_total();
DROP FUNCTION IF EXISTS expense_report_keep();
DROP FUNCTION IF EXISTS expense_payment_totals();
