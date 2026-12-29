/*
  # [app: contactsfeature] Contact activities, avatar bucket and AI tool analytics

  1. Why (found by checking every table and bucket the code uses against the live project)
     - `contact_activities` already exists on the shared project and belongs to another app
       (columns kind / detail / tenant_id, tenant policy, anon has full access), so this app's
       activity log writes (activity_type / description / metadata) failed. This app now uses its own
       `cf_contact_activities`.
     - `ai_tool_analytics` was written by every AI panel but no migration created it.
     - The `avatars` bucket belongs to another app; avatars now go to this app's own `cf-avatars`.
  2. Changes
     - `cf_contact_activities` (owner RLS, FK to cf_contacts, user_id defaults to auth.uid()).
     - `ai_tool_analytics` (owner insert/select).
     - Public-read bucket `cf-avatars`; users can write only inside a folder named for their user id.
     - Table labels follow the `[app: contactsfeature]` convention; DML granted to `authenticated` only.
  3. Security
     - RLS on both tables with separate SELECT / INSERT / UPDATE / DELETE policies.
     - Nothing here touches another app's table or bucket.
*/

CREATE TABLE IF NOT EXISTS cf_contact_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES cf_contacts(id) ON DELETE CASCADE,
  activity_type text NOT NULL,
  description text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cf_contact_activities_contact_idx ON cf_contact_activities (contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS cf_contact_activities_user_idx ON cf_contact_activities (user_id);

ALTER TABLE cf_contact_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own contact activities" ON cf_contact_activities;
CREATE POLICY "Users can view own contact activities" ON cf_contact_activities
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can add own contact activities" ON cf_contact_activities;
CREATE POLICY "Users can add own contact activities" ON cf_contact_activities
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM cf_contacts c WHERE c.id = contact_id AND c.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Users can update own contact activities" ON cf_contact_activities;
CREATE POLICY "Users can update own contact activities" ON cf_contact_activities
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own contact activities" ON cf_contact_activities;
CREATE POLICY "Users can delete own contact activities" ON cf_contact_activities
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS ai_tool_analytics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  action text,
  contact_id text,
  deal_id text,
  start_time timestamptz,
  end_time timestamptz,
  response_time numeric,
  success boolean,
  error text,
  ai_provider text,
  model text,
  user_agent text,
  session_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_tool_analytics_user_idx ON ai_tool_analytics (user_id, created_at DESC);

ALTER TABLE ai_tool_analytics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own AI tool analytics" ON ai_tool_analytics;
CREATE POLICY "Users can view own AI tool analytics" ON ai_tool_analytics
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can add own AI tool analytics" ON ai_tool_analytics;
CREATE POLICY "Users can add own AI tool analytics" ON ai_tool_analytics
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

COMMENT ON TABLE cf_contact_activities IS '[app: contactsfeature] Contact activity log (own table: contact_activities belongs to another app)';
COMMENT ON TABLE ai_tool_analytics IS '[app: contactsfeature] AI tool usage analytics per user';

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE cf_contact_activities TO authenticated;
GRANT SELECT, INSERT ON TABLE ai_tool_analytics TO authenticated;

-- Avatars: public read (they are shown in lists), writes only inside the caller's own folder.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('cf-avatars', 'cf-avatars', true, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "cf-avatars owners can upload" ON storage.objects;
CREATE POLICY "cf-avatars owners can upload" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'cf-avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "cf-avatars owners can update" ON storage.objects;
CREATE POLICY "cf-avatars owners can update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'cf-avatars' AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (bucket_id = 'cf-avatars' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "cf-avatars owners can delete" ON storage.objects;
CREATE POLICY "cf-avatars owners can delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'cf-avatars' AND (storage.foldername(name))[1] = auth.uid()::text);
