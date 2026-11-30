-- Up Migration
-- Comments on the budget's month grid (ADR-078): on a category (a row heading), a month (a column heading), or one
-- category's amount in one month. Written by the owner, or by the assistant once the owner has approved them.
CREATE TABLE budget_comments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id  uuid REFERENCES budget_categories (id) ON DELETE CASCADE,
  month        text CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  author       text NOT NULL CHECK (author IN ('owner', 'assistant')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (category_id IS NOT NULL OR month IS NOT NULL)
);
CREATE INDEX budget_comments_category_idx ON budget_comments (category_id, month);

-- Comments the assistant proposes in a chat and the owner applies or discards.
CREATE TABLE budget_comment_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 200),
  changes          jsonb NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'discarded', 'replaced')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_at       timestamptz
);
CREATE UNIQUE INDEX budget_comment_proposals_pending_idx ON budget_comment_proposals (conversation_id) WHERE status = 'pending';

-- Down Migration
DROP TABLE IF EXISTS budget_comment_proposals;
DROP TABLE IF EXISTS budget_comments;
