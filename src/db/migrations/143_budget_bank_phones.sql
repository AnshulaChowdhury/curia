-- Up Migration
-- Phone numbers Plaid's window can be prefilled with, one per person who connects banks. The number is NOT here: it lives
-- in the encrypted vault under plaid_phone_<id>. A connection remembers which one it was made with, for logging in again.
CREATE TABLE budget_bank_phones (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX budget_bank_phones_name ON budget_bank_phones (lower(name));

ALTER TABLE budget_bank_links ADD COLUMN phone_id uuid REFERENCES budget_bank_phones (id) ON DELETE SET NULL;

-- Down Migration
ALTER TABLE budget_bank_links DROP COLUMN phone_id;
DROP TABLE budget_bank_phones;
