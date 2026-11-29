-- Up Migration
-- What Curia has sent to QuickBooks for expense reports (ADR-077): one bill per report, and bill payments for its
-- repayments. A row is written before QuickBooks is called, so an attempt is never forgotten.
CREATE TABLE expense_sends (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('bill', 'bill_payment')),
  report_id       uuid REFERENCES expense_reports (id) ON DELETE RESTRICT,   -- the report a bill is for
  vendor_id       text NOT NULL,
  -- sending: asked, no answer recorded. unclear: no usable answer. mismatch: in QuickBooks, but not what was sent.
  -- gone: no longer in QuickBooks.
  status          text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'unclear', 'sent', 'mismatch', 'gone')),
  linked          boolean NOT NULL DEFAULT false,       -- an entry already in QuickBooks, recorded rather than sent
  request_id      text NOT NULL UNIQUE,                 -- QuickBooks' guard against creating it twice; reused on a retry
  doc_number      text NOT NULL CHECK (char_length(doc_number) <= 21),
  payload         jsonb NOT NULL,
  expected_cents  bigint NOT NULL CHECK (expected_cents > 0),
  qbo_id          text,
  problem         text,
  attempted_at    timestamptz NOT NULL DEFAULT now(),
  checked_at      timestamptz,
  CHECK ((kind = 'bill') = (report_id IS NOT NULL)),
  CHECK (status NOT IN ('sent', 'mismatch') OR qbo_id IS NOT NULL)
);
CREATE UNIQUE INDEX expense_sends_one_bill ON expense_sends (report_id) WHERE kind = 'bill';

-- An attempt the owner dropped without an answer. Sending exactly the same entry again reuses its request id, so that
-- QuickBooks still knows it for the same request if the first one did arrive.
CREATE TABLE expense_dropped_requests (
  doc_number    text NOT NULL,
  payload_hash  text NOT NULL,
  request_id    text NOT NULL,
  PRIMARY KEY (doc_number, payload_hash)
);

ALTER TABLE expense_payments ADD COLUMN send_id uuid REFERENCES expense_sends (id) ON DELETE SET NULL;
CREATE INDEX expense_payments_send ON expense_payments (send_id) WHERE send_id IS NOT NULL;

-- A payment still cannot be edited; the one thing that changes is which send carried it. One that has been sent stays.
CREATE OR REPLACE FUNCTION expense_payment_totals() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'send_id') IS DISTINCT FROM (to_jsonb(OLD) - 'send_id')
       OR (OLD.send_id IS NOT NULL AND NEW.send_id IS NOT NULL AND NEW.send_id <> OLD.send_id) THEN
      RAISE EXCEPTION 'A payment cannot be changed' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_payment_fixed';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'INSERT' THEN
    UPDATE expense_reports SET paid_cents = paid_cents + NEW.amount_cents WHERE id = NEW.report_id;
    UPDATE expense_bank_payments SET applied_cents = applied_cents + NEW.amount_cents WHERE id = NEW.bank_payment_id;
    RETURN NEW;
  END IF;
  IF OLD.send_id IS NOT NULL THEN
    RAISE EXCEPTION 'That payment is in QuickBooks' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_payment_sent';
  END IF;
  UPDATE expense_reports SET paid_cents = paid_cents - OLD.amount_cents WHERE id = OLD.report_id;
  UPDATE expense_bank_payments SET applied_cents = applied_cents - OLD.amount_cents WHERE id = OLD.bank_payment_id;
  RETURN OLD;
END;
$$;

-- A report with a bill in QuickBooks, or on its way there, stays as it was sent.
CREATE FUNCTION expense_report_sent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'submitted' AND NEW.status = 'draft' AND EXISTS (SELECT 1 FROM expense_sends s WHERE s.report_id = OLD.id) THEN
    RAISE EXCEPTION 'That report is in QuickBooks' USING ERRCODE = 'check_violation', CONSTRAINT = 'expense_report_sent';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER expense_reports_sent BEFORE UPDATE OF status ON expense_reports
  FOR EACH ROW EXECUTE FUNCTION expense_report_sent_guard();

-- Down Migration
DROP TRIGGER IF EXISTS expense_reports_sent ON expense_reports;
DROP FUNCTION IF EXISTS expense_report_sent_guard();
CREATE OR REPLACE FUNCTION expense_payment_totals() RETURNS trigger LANGUAGE plpgsql AS $$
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
ALTER TABLE expense_payments DROP COLUMN IF EXISTS send_id;
DROP TABLE IF EXISTS expense_sends;
DROP TABLE IF EXISTS expense_dropped_requests;
