-- Up Migration
-- Transfers between the owner's own accounts, and the accounts that count towards savings categories (ADR-080).
ALTER TABLE budget_transactions
  ADD COLUMN transfer          boolean NOT NULL DEFAULT false,
  ADD COLUMN transfer_account  text,                -- the other account; null: outside Curia
  ADD COLUMN transfer_peer_id  uuid REFERENCES budget_transactions (id) ON DELETE SET NULL,   -- the other side
  ADD COLUMN before_transfer   jsonb,               -- the category it had, to go back to
  ADD CONSTRAINT budget_transfer_fields CHECK (transfer OR (transfer_account IS NULL AND transfer_peer_id IS NULL AND before_transfer IS NULL)),
  ADD CONSTRAINT budget_transfer_uncategorised CHECK (NOT transfer OR category_id IS NULL);
CREATE UNIQUE INDEX budget_transfer_peer_once ON budget_transactions (transfer_peer_id) WHERE transfer_peer_id IS NOT NULL;

-- Two sides of one transfer point at each other, move opposite amounts and name each other's account. Checked at the end
-- of the transaction, once both have been written.
CREATE FUNCTION budget_transfer_peer_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  me budget_transactions%ROWTYPE;
BEGIN
  SELECT * INTO me FROM budget_transactions WHERE id = NEW.id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF (me.transfer_peer_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM budget_transactions p WHERE p.id = me.transfer_peer_id AND p.transfer_peer_id = me.id
          AND p.amount_cents = -me.amount_cents AND p.account <> me.account AND p.account = me.transfer_account))
     OR EXISTS (SELECT 1 FROM budget_transactions q WHERE q.transfer_peer_id = me.id AND me.transfer_peer_id IS DISTINCT FROM q.id) THEN
    RAISE EXCEPTION 'The two sides of a transfer do not match' USING ERRCODE = 'check_violation', CONSTRAINT = 'budget_transfer_peer';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER budget_transfer_peers AFTER INSERT OR UPDATE ON budget_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION budget_transfer_peer_check();

-- The accounts that count towards a savings category. One whose category is archived, or no longer a savings one, counts
-- towards nothing until it is given another. `inside_only`: what else happens in the account (trades, interest,
-- fees) is not spending or income.
CREATE TABLE budget_savings_accounts (
  account      text PRIMARY KEY CHECK (char_length(account) BETWEEN 1 AND 120),
  category_id  uuid NOT NULL REFERENCES budget_categories (id) ON DELETE CASCADE,
  inside_only  boolean NOT NULL DEFAULT false
);

-- Whether a transaction is left out of spending, income and "to categorise": a transfer, or unsettled activity inside an
-- account marked as holding savings only. A category the owner or a rule chose always counts.
CREATE FUNCTION budget_set_aside(p_account text, p_source text, p_transfer boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_transfer OR (COALESCE(p_source, '') NOT IN ('you', 'rule') AND EXISTS (
    SELECT 1 FROM budget_savings_accounts a JOIN budget_categories c ON c.id = a.category_id
    WHERE a.account = p_account AND a.inside_only AND c.kind = 'savings' AND c.archived_at IS NULL))
$$;

-- Down Migration
DROP FUNCTION IF EXISTS budget_set_aside(text, text, boolean);
DROP TABLE IF EXISTS budget_savings_accounts;
DROP TRIGGER IF EXISTS budget_transfer_peers ON budget_transactions;
DROP FUNCTION IF EXISTS budget_transfer_peer_check();
ALTER TABLE budget_transactions
  DROP CONSTRAINT IF EXISTS budget_transfer_fields,
  DROP CONSTRAINT IF EXISTS budget_transfer_uncategorised,
  DROP COLUMN IF EXISTS before_transfer,
  DROP COLUMN IF EXISTS transfer_peer_id,
  DROP COLUMN IF EXISTS transfer_account,
  DROP COLUMN IF EXISTS transfer;
