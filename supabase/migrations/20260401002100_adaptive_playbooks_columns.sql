/*
  # adaptive_playbooks: columns the generator actually saves

  The adaptive-playbook function saves a playbook per contact, but the original table (20260120185657) had no
  contact_id / current_stage / automation_type / recommended_actions / automation_sequence / conditions /
  fallback_actions / ai_provider columns and `name` was NOT NULL, so every save failed (and the error was ignored).

  - adds the missing columns (all IF NOT EXISTS, jsonb lists default to '[]')
  - `name` gets a default so generated playbooks without a title still save
  - `triggers` / `success_metrics` were created as '{}' objects; the generator stores lists, jsonb accepts both
  - owner RLS policies already exist (user_id = auth.uid()); the function stamps user_id
*/
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE;
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS current_stage text;
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS automation_type text;
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS recommended_actions jsonb NOT NULL DEFAULT '[]';
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS automation_sequence jsonb NOT NULL DEFAULT '[]';
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS conditions jsonb NOT NULL DEFAULT '[]';
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS fallback_actions jsonb NOT NULL DEFAULT '[]';
ALTER TABLE adaptive_playbooks ADD COLUMN IF NOT EXISTS ai_provider text;
ALTER TABLE adaptive_playbooks ALTER COLUMN name SET DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_adaptive_playbooks_contact_id ON adaptive_playbooks (contact_id);
