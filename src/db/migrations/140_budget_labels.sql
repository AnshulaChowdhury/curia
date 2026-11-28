-- Up Migration
-- Labels the owner makes ("Joint", a name) and puts on accounts and budget categories, one each at most.
CREATE TABLE budget_labels (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX budget_labels_name_idx ON budget_labels (lower(name));

-- Bank and file-imported accounts exist only as the name on their transactions, so their label is kept by that name.
-- It stays when a bank is disconnected, and applies again when the account is added back.
CREATE TABLE budget_account_labels (
  account   text PRIMARY KEY CHECK (char_length(account) BETWEEN 1 AND 60),
  label_id  uuid NOT NULL REFERENCES budget_labels(id) ON DELETE CASCADE
);
CREATE INDEX budget_account_labels_label_idx ON budget_account_labels (label_id);

ALTER TABLE budget_categories ADD COLUMN label_id uuid REFERENCES budget_labels(id) ON DELETE SET NULL;

-- Hand-kept assets and debts carry their own label; a bank balance takes the one of its account name.
ALTER TABLE budget_accounts ADD COLUMN label_id uuid REFERENCES budget_labels(id) ON DELETE SET NULL;
ALTER TABLE budget_accounts ADD CONSTRAINT budget_accounts_label_hand_kept CHECK (label_id IS NULL OR link_id IS NULL);

-- An account's name no longer changes once recorded, so there is nothing left to pin. Names are stored on transactions
-- without trailing spaces, and the history has to match them.
UPDATE budget_bank_account_history SET label = rtrim(label);
ALTER TABLE budget_bank_account_history DROP COLUMN label_pinned;

-- Down Migration
ALTER TABLE budget_bank_account_history ADD COLUMN label_pinned boolean NOT NULL DEFAULT false;
ALTER TABLE budget_accounts DROP CONSTRAINT IF EXISTS budget_accounts_label_hand_kept;
ALTER TABLE budget_accounts DROP COLUMN IF EXISTS label_id;
ALTER TABLE budget_categories DROP COLUMN IF EXISTS label_id;
DROP TABLE IF EXISTS budget_account_labels;
DROP TABLE IF EXISTS budget_labels;
