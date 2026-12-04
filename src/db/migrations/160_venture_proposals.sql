-- Up Migration
-- Changes to a business's plan that the assistant proposes in a chat and the owner applies or discards (ADR-096).
-- One waits per chat; a new one replaces it. Applying makes every change or none.
CREATE TABLE venture_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 200),
  node_id          uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  summary          text NOT NULL DEFAULT '' CHECK (char_length(summary) <= 500),
  changes          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'discarded', 'replaced')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_at       timestamptz
);
CREATE UNIQUE INDEX venture_proposals_pending_idx ON venture_proposals (conversation_id) WHERE status = 'pending';

-- Down Migration
DROP TABLE IF EXISTS venture_proposals;
