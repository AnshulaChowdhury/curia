-- Up Migration
-- Splits of transactions across categories that the assistant proposes in a chat, and the owner applies or discards
-- (ADR-095). `changes` holds, for each transaction, what the card shows: its date, payee, account and amount when
-- proposed, and the parts with their category ids, names and cents.
CREATE TABLE budget_split_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 200),
  changes          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'discarded', 'replaced')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_at       timestamptz
);
CREATE UNIQUE INDEX budget_split_proposals_pending_idx ON budget_split_proposals (conversation_id) WHERE status = 'pending';

-- Down Migration
DROP TABLE IF EXISTS budget_split_proposals;
