/*
  # AI usage quota and tenant-isolation fixes

  1. New: per-user daily AI quota
    - Table `ai_usage_quota(user_id, day, count)`, primary key (user_id, day). RLS is enabled and NO policy is
      created, and all table privileges are revoked from anon/authenticated: users cannot read or write it
      directly. Only the SECURITY DEFINER function below touches it.
    - Function `consume_ai_quota(p_limit int) RETURNS boolean`: uses auth.uid() (never a caller-supplied id),
      atomically increments today's (UTC) counter and returns false once `p_limit` is reached. Called by the
      edge functions through supabase/functions/_shared/auth.ts (env AI_DAILY_QUOTA, default 500).
      Execute is granted to `authenticated` only.

  2. Storage: `generated-images` and `generated-thumbnails` buckets become PRIVATE (public = false)
    - The per-owner storage.objects policies (first folder = auth.uid()) already exist and keep working.
    - APP CHANGE REQUIRED: getPublicUrl() URLs stop working. Use createSignedUrl(path, ttl) (client, as the
      owner) or the service role (server). `generated_images.url` / `thumbnail_url` currently hold public URLs;
      use `generated_images.filename` as the object path when signing.
      Affected code: src/services/imageStorage.service.ts, netlify/functions/gemini-image-generator.js.

  3. `generated_images`: the single `FOR ALL` policy is replaced by separate SELECT / INSERT / UPDATE / DELETE
     policies, each owner-scoped with WITH CHECK where applicable.

  4. Permissive `USING (true)` policies removed
    - `playbooks` (legacy table, had no owner): add `user_id uuid DEFAULT auth.uid()` (nullable, no safe
      backfill exists), replace the authenticated `FOR ALL USING (true)` policy with four owner-scoped
      policies. Pre-existing rows have user_id NULL and are visible to the service role only.
    - `outbound_agents` (global agent catalog keyed by a UNIQUE `key`, has no owner and cannot get one without
      breaking that uniqueness): every authenticated policy is dropped; the table is service-role only
      (Netlify/edge functions use the service key; no frontend code reads it).
    - `contact_agent_settings`: every policy dropped and recreated as four contact-ownership policies
      (defensive: earlier migrations dropped the permissive policy by name only).

  5. Idempotent; nothing here deletes tenant data.
*/

SET LOCAL lock_timeout = '5s';

-- 1. Quota ------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ai_usage_quota (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date),
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

ALTER TABLE public.ai_usage_quota ENABLE ROW LEVEL SECURITY;
-- Intentionally no policies: no direct table access for users.
REVOKE ALL ON TABLE public.ai_usage_quota FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_ai_quota(p_limit integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_day date := (now() AT TIME ZONE 'utc')::date;
  v_count integer;
BEGIN
  IF v_uid IS NULL OR p_limit IS NULL OR p_limit < 1 THEN
    RETURN false;
  END IF;

  INSERT INTO public.ai_usage_quota AS q (user_id, day, count)
  VALUES (v_uid, v_day, 1)
  ON CONFLICT (user_id, day)
  DO UPDATE SET count = q.count + 1
  WHERE q.count < p_limit
  RETURNING q.count INTO v_count;

  RETURN v_count IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota(integer) TO authenticated;

-- 2. Private image buckets ----------------------------------------------------

UPDATE storage.buckets SET public = false WHERE id IN ('generated-images', 'generated-thumbnails');

-- 3. generated_images: per-command policies -------------------------------------

ALTER TABLE public.generated_images ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'generated_images' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.generated_images', pol.policyname);
  END LOOP;
END $$;

CREATE POLICY "generated_images_select_own" ON public.generated_images
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()));

CREATE POLICY "generated_images_insert_own" ON public.generated_images
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()));

CREATE POLICY "generated_images_update_own" ON public.generated_images
  FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

CREATE POLICY "generated_images_delete_own" ON public.generated_images
  FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()));

-- 4a. playbooks: owner-scoped -----------------------------------------------------

ALTER TABLE public.playbooks ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid();
CREATE INDEX IF NOT EXISTS idx_playbooks_user_id ON public.playbooks(user_id);
ALTER TABLE public.playbooks ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'playbooks' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.playbooks', pol.policyname);
  END LOOP;
END $$;

CREATE POLICY "playbooks_select_own" ON public.playbooks
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()));

CREATE POLICY "playbooks_insert_own" ON public.playbooks
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()));

CREATE POLICY "playbooks_update_own" ON public.playbooks
  FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

CREATE POLICY "playbooks_delete_own" ON public.playbooks
  FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()));

-- 4b. outbound_agents: service-role only (global catalog, no owner column) ---------

ALTER TABLE public.outbound_agents ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'outbound_agents' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.outbound_agents', pol.policyname);
  END LOOP;
END $$;
-- No policy is created: with RLS enabled, only the service role (which bypasses RLS) can access the table.

-- 4c. contact_agent_settings: contact ownership --------------------------------------

ALTER TABLE public.contact_agent_settings ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_agent_settings' LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.contact_agent_settings', pol.policyname);
  END LOOP;
END $$;

CREATE POLICY "contact_agent_settings_select_own" ON public.contact_agent_settings
  FOR SELECT TO authenticated
  USING (contact_id IN (SELECT id FROM public.contacts WHERE user_id = (select auth.uid())));

CREATE POLICY "contact_agent_settings_insert_own" ON public.contact_agent_settings
  FOR INSERT TO authenticated
  WITH CHECK (contact_id IN (SELECT id FROM public.contacts WHERE user_id = (select auth.uid())));

CREATE POLICY "contact_agent_settings_update_own" ON public.contact_agent_settings
  FOR UPDATE TO authenticated
  USING (contact_id IN (SELECT id FROM public.contacts WHERE user_id = (select auth.uid())))
  WITH CHECK (contact_id IN (SELECT id FROM public.contacts WHERE user_id = (select auth.uid())));

CREATE POLICY "contact_agent_settings_delete_own" ON public.contact_agent_settings
  FOR DELETE TO authenticated
  USING (contact_id IN (SELECT id FROM public.contacts WHERE user_id = (select auth.uid())));
