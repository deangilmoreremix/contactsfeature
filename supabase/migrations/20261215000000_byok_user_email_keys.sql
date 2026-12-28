-- [app: contactsfeature] SmartCRM migration: byok user email keys. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # BYOK: per-user email provider keys

  The platform no longer holds a Resend/SendGrid key. Each user connects their own provider
  account; server functions send mail with the caller's key and verified from-address.

  1. New tables
     - `user_email_keys`: AES-256-GCM ciphertext of the user's provider API key
       (`v1.<iv>.<tag>.<ct>`, bound to the user as AAD `email:<user id>`). RLS is enabled with
       NO policies for clients: only the service role (server functions) can read or write it.
     - `user_email_settings`: non-secret sender details the UI shows (provider, from address and
       name, last four characters of the key, validation time).
  2. Security
     - Both tables have RLS enabled.
     - `user_email_settings` has an owner SELECT policy only. Writes go through the `email-key`
       function so a client cannot point a saved key at a different sender or provider without
       re-verifying it.
  3. Notes
     - Encryption uses KEY_ENCRYPTION_SECRET, the same secret as `user_ai_keys`.
     - Nothing here is applied automatically.
*/

CREATE TABLE IF NOT EXISTS user_email_keys (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  ciphertext text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE user_email_keys ENABLE ROW LEVEL SECURITY;
-- Intentionally no policies: deny all for anon/authenticated; the service role bypasses RLS.
REVOKE ALL ON user_email_keys FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS user_email_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('resend', 'sendgrid')),
  from_email text NOT NULL,
  from_name text,
  key_last4 text,
  key_validated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE user_email_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own email settings" ON user_email_settings;
CREATE POLICY "Users can view own email settings" ON user_email_settings
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- No client INSERT/UPDATE/DELETE policies: only the email-key function (service role) writes.
REVOKE INSERT, UPDATE, DELETE ON user_email_settings FROM anon, authenticated;
