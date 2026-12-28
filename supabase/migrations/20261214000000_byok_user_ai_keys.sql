-- [app: contactsfeature] SmartCRM migration: byok user ai keys. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # BYOK: per-user OpenAI keys

  The platform no longer holds an OpenAI key. Each user supplies their own; server
  functions look it up by the caller's login and call OpenAI with it.

  1. New tables
     - `user_ai_keys`: AES-256-GCM ciphertext of the user's key (`v1.<iv>.<tag>.<ct>`,
       user id bound as AAD). RLS is enabled with NO policies for clients: only the
       service role (server functions) can read or write it.
     - `user_ai_settings`: non-secret metadata the UI reads directly (last four
       characters, validation time, preferred model).
  2. Security
     - Both tables have RLS enabled.
     - `user_ai_settings` has separate owner SELECT/INSERT/UPDATE/DELETE policies.
     - Clients cannot write `user_ai_keys` or `key_last4`/`key_validated_at` through
       policies on the secret table; settings rows are only a display convenience.
  3. Notes
     - Encryption is done by the `ai-key` Netlify function with KEY_ENCRYPTION_SECRET.
     - Nothing here is applied automatically.
*/

CREATE TABLE IF NOT EXISTS user_ai_keys (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  ciphertext text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE user_ai_keys ENABLE ROW LEVEL SECURITY;
-- Intentionally no policies: deny all for anon/authenticated; the service role bypasses RLS.
REVOKE ALL ON user_ai_keys FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS user_ai_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  key_last4 text,
  key_validated_at timestamptz,
  preferred_model text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The table may already exist from 20260107220000 with different columns; make sure ours are there.
ALTER TABLE user_ai_settings ADD COLUMN IF NOT EXISTS key_last4 text;
ALTER TABLE user_ai_settings ADD COLUMN IF NOT EXISTS key_validated_at timestamptz;
ALTER TABLE user_ai_settings ADD COLUMN IF NOT EXISTS preferred_model text;

ALTER TABLE user_ai_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own AI settings" ON user_ai_settings;
CREATE POLICY "Users can view own AI settings" ON user_ai_settings
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own AI settings" ON user_ai_settings;
CREATE POLICY "Users can insert own AI settings" ON user_ai_settings
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own AI settings" ON user_ai_settings;
CREATE POLICY "Users can update own AI settings" ON user_ai_settings
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own AI settings" ON user_ai_settings;
CREATE POLICY "Users can delete own AI settings" ON user_ai_settings
  FOR DELETE TO authenticated USING (auth.uid() = user_id);
