-- Up Migration
-- When a model was last asked which category a transaction belongs in, so an unanswered one is not asked about again on
-- every bank sync. The answer itself is the existing category_id, source 'agent_guess' and confidence.
ALTER TABLE budget_transactions ADD COLUMN ai_asked_at timestamptz;

-- Down Migration
ALTER TABLE budget_transactions DROP COLUMN IF EXISTS ai_asked_at;
