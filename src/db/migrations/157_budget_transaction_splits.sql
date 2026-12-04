-- Up Migration
-- One transaction split across several categories (ADR-093). A split transaction has no category of its own: its parts
-- carry the categories and the amounts, and every total by category reads `budget_allocations`, which returns an
-- unsplit transaction as one row and a split one as one row per part. Only the owner splits, so a split is source 'you',
-- which the rules and the AI categoriser already leave alone.
ALTER TABLE budget_transactions ADD COLUMN split boolean NOT NULL DEFAULT false;
ALTER TABLE budget_transactions DROP CONSTRAINT budget_transactions_check;
ALTER TABLE budget_transactions ADD CONSTRAINT budget_category_source CHECK (
  CASE WHEN split THEN category_id IS NULL AND source = 'you' AND rule_id IS NULL AND confidence IS NULL AND NOT transfer
       ELSE (category_id IS NULL) = (source IS NULL) END);

CREATE TABLE budget_transaction_splits (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id  uuid NOT NULL REFERENCES budget_transactions (id) ON DELETE CASCADE,
  category_id     uuid NOT NULL REFERENCES budget_categories (id) ON DELETE RESTRICT,
  -- Same sign as the transaction, never zero; the parts add up to it exactly.
  amount_cents    integer NOT NULL CHECK (amount_cents <> 0),
  note            text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  position        smallint NOT NULL CHECK (position >= 0),
  CONSTRAINT budget_split_position_once UNIQUE (transaction_id, position),
  CONSTRAINT budget_split_category_once UNIQUE (transaction_id, category_id)
);
CREATE INDEX budget_transaction_splits_category ON budget_transaction_splits (category_id);

-- Nothing new goes into an archived category, a part included (the function from migration 133 reads only category_id).
CREATE TRIGGER budget_splits_category_open BEFORE INSERT OR UPDATE OF category_id ON budget_transaction_splits
  FOR EACH ROW EXECUTE FUNCTION budget_refuse_archived_category();

-- A split transaction has at least two parts, of its own sign, adding up to its amount; an unsplit one has none. Checked
-- at the end of the database transaction, once the transaction and all its parts have been written.
CREATE FUNCTION budget_split_check_one(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  t budget_transactions%ROWTYPE;
  n integer;
  total bigint;
  wrong_sign integer;
BEGIN
  SELECT * INTO t FROM budget_transactions WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*), COALESCE(sum(amount_cents), 0), count(*) FILTER (WHERE sign(amount_cents) <> sign(t.amount_cents))
    INTO n, total, wrong_sign FROM budget_transaction_splits WHERE transaction_id = p_id;
  IF (t.split AND (n < 2 OR total <> t.amount_cents OR wrong_sign > 0)) OR (NOT t.split AND n > 0) THEN
    RAISE EXCEPTION 'The parts of a split do not add up to the transaction'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'budget_split_total';
  END IF;
END;
$$;

CREATE FUNCTION budget_split_check_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM budget_split_check_one(NEW.id);
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER budget_split_total_transaction AFTER INSERT OR UPDATE OF split, amount_cents ON budget_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION budget_split_check_transaction();

CREATE FUNCTION budget_split_check_part() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM budget_split_check_one(OLD.transaction_id); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM budget_split_check_one(NEW.transaction_id); END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER budget_split_total_part AFTER INSERT OR UPDATE OR DELETE ON budget_transaction_splits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION budget_split_check_part();

-- What each category got: an unsplit transaction whole, a split one part by part. Every total by category reads this.
CREATE VIEW budget_allocations AS
  SELECT t.id AS transaction_id, t.category_id, t.amount_cents, t.txn_date, t.account, t.source, t.transfer, NULL::uuid AS split_id
  FROM budget_transactions t WHERE NOT t.split
  UNION ALL
  SELECT t.id, s.category_id, s.amount_cents, t.txn_date, t.account, t.source, t.transfer, s.id
  FROM budget_transactions t JOIN budget_transaction_splits s ON s.transaction_id = t.id WHERE t.split;

-- Down Migration
DROP VIEW IF EXISTS budget_allocations;
DROP TRIGGER IF EXISTS budget_split_total_part ON budget_transaction_splits;
DROP TRIGGER IF EXISTS budget_split_total_transaction ON budget_transactions;
DROP FUNCTION IF EXISTS budget_split_check_part();
DROP FUNCTION IF EXISTS budget_split_check_transaction();
DROP FUNCTION IF EXISTS budget_split_check_one(uuid);
DROP TABLE IF EXISTS budget_transaction_splits;
-- A split one goes back to waiting for a category. Checked now, so the table can be altered after.
SET CONSTRAINTS ALL IMMEDIATE;
UPDATE budget_transactions SET source = NULL WHERE split;
ALTER TABLE budget_transactions DROP CONSTRAINT IF EXISTS budget_category_source;
ALTER TABLE budget_transactions ADD CONSTRAINT budget_transactions_check CHECK ((category_id IS NULL) = (source IS NULL));
ALTER TABLE budget_transactions DROP COLUMN IF EXISTS split;
