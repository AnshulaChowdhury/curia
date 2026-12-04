-- Up Migration
-- Files the owner attaches in the web chat, and the files a business keeps (the business-plan import plan,
-- docs/wip/2026-12-04-projects-business-plan-import.md). The original bytes are kept so a business's plan and pro forma
-- can be found again on its Files tab. The server never parses them, apart from reading a PDF's text: a Word file's text
-- comes from the browser's sandboxed converter, a spreadsheet's cells live in budget_sheets as before. A file attached
-- in a chat and never filed to a business is deleted after 7 days.
CREATE TABLE chat_files (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  text NOT NULL CHECK (char_length(conversation_id) BETWEEN 1 AND 200),
  filename         text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  format           text NOT NULL CHECK (format IN ('docx', 'pdf', 'md', 'xlsx', 'csv')),
  bytes            bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- A document's cleaned text; null until it has been read (a Word file is read in the browser after upload).
  text             text CHECK (text IS NULL OR char_length(text) BETWEEN 1 AND 200000),
  pages            integer CHECK (pages IS NULL OR pages >= 1),
  -- A spreadsheet's cells, as the grid beside the chat shows them.
  sheet_id         uuid REFERENCES budget_sheets (id) ON DELETE SET NULL,
  status           text NOT NULL DEFAULT 'attached' CHECK (status IN ('attached', 'detached', 'filed')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '7 days',
  CHECK (sheet_id IS NULL OR format IN ('xlsx', 'csv')),
  CHECK (text IS NULL OR format NOT IN ('xlsx', 'csv'))
);
CREATE INDEX chat_files_conversation_idx ON chat_files (conversation_id) WHERE status = 'attached';
CREATE INDEX chat_files_expiry_idx ON chat_files (expires_at) WHERE status <> 'filed';

-- A business's own files: business plans, pro formas and the like. Archived, never deleted.
CREATE TABLE venture_files (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id        uuid NOT NULL REFERENCES venture_nodes (id) ON DELETE CASCADE,
  filename       text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
  format         text NOT NULL CHECK (format IN ('docx', 'pdf', 'md', 'xlsx', 'csv')),
  kind           text NOT NULL DEFAULT 'other' CHECK (kind IN ('business_plan', 'pro_forma', 'other')),
  bytes          bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  text           text CHECK (text IS NULL OR char_length(text) BETWEEN 1 AND 200000),
  pages          integer CHECK (pages IS NULL OR pages >= 1),
  uploaded_from  text NOT NULL CHECK (uploaded_from IN ('chat', 'projects')),
  -- The proposal it was filed with, if any.
  proposal_id    uuid REFERENCES venture_proposals (id) ON DELETE SET NULL,
  archived_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX venture_files_node_idx ON venture_files (node_id, created_at DESC);
-- The same file is not kept twice by one business.
CREATE UNIQUE INDEX venture_files_dedupe_idx ON venture_files (node_id, sha256) WHERE archived_at IS NULL;

-- Down Migration
DROP TABLE IF EXISTS venture_files;
DROP TABLE IF EXISTS chat_files;
