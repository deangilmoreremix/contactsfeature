/*
  # Media, memory and heatmap backends (voice, video, deal risk, agent memory)

  Supports the Netlify functions voice-agent, video-agent, deal-heatmap, mood-preview, memory-get.

  1. New columns (all IF NOT EXISTS, nullable, no data rewrite)
    - `voice_jobs`: audio_mime, mood, error
    - `video_jobs`: video_url, mood, error
    - `deals`: risk_reason, next_action, risk_factors (jsonb), risk_updated_at
    - `deals.user_id` / `agent_memory.user_id` (uuid, references auth.users, DEFAULT auth.uid()), backfilled
      from contacts.user_id via contact_id. Deals without a contact (contact_id NULL) now have an owner
      and stay visible to the user who created them.

  2. Job status values used by the backends (status is free text, no constraint change)
    - voice_jobs: pending | processing | ready | needs_provider | sent | failed
    - video_jobs: pending | processing | needs_provider | ready | failed

  3. Security (RLS)
    - `agent_memory` and `deals` previously had a permissive `USING (true)` policy for every
      authenticated user, so any signed-in user could read or edit every tenant's memory and deals.
      EVERY existing policy on both tables is dropped (looping over pg_policies, not just known names)
      and replaced by separate SELECT / INSERT / UPDATE / DELETE policies with the ownership rule
        user_id = auth.uid() OR contact_id IN (SELECT id FROM contacts WHERE user_id = auth.uid())
      INSERT / UPDATE WITH CHECK enforce the same rule, and additionally refuse a contact_id that belongs
      to someone else (a row cannot be attached to another tenant's contact).
    - Legacy rows with neither a user_id (no contact to backfill from) nor an owned contact are visible
      only to the service role (Netlify / edge functions using the service key).
    - voice_jobs / video_jobs already have per-operation contact-ownership policies
      (20260121165909) and are not touched here besides RLS being re-asserted.

  Apply with the normal migration flow; nothing here is destructive to data.
*/

-- 1. Columns ---------------------------------------------------------------

ALTER TABLE public.voice_jobs ADD COLUMN IF NOT EXISTS audio_mime text;
ALTER TABLE public.voice_jobs ADD COLUMN IF NOT EXISTS mood text;
ALTER TABLE public.voice_jobs ADD COLUMN IF NOT EXISTS error text;

ALTER TABLE public.video_jobs ADD COLUMN IF NOT EXISTS video_url text;
ALTER TABLE public.video_jobs ADD COLUMN IF NOT EXISTS mood text;
ALTER TABLE public.video_jobs ADD COLUMN IF NOT EXISTS error text;

ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS risk_reason text;
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS next_action text;
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS risk_factors jsonb;
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS risk_updated_at timestamptz;

-- Helper indexes for the ownership joins used by the policies below
CREATE INDEX IF NOT EXISTS idx_agent_memory_contact_id_type ON public.agent_memory(contact_id, memory_type);
CREATE INDEX IF NOT EXISTS idx_deals_contact_id ON public.deals(contact_id);

-- Owner columns (added without the default first: a volatile default would be evaluated once at ALTER time).
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.agent_memory ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;

UPDATE public.deals d
SET user_id = c.user_id
FROM public.contacts c
WHERE d.contact_id = c.id AND d.user_id IS NULL AND c.user_id IS NOT NULL;

UPDATE public.agent_memory m
SET user_id = c.user_id
FROM public.contacts c
WHERE m.contact_id = c.id AND m.user_id IS NULL AND c.user_id IS NOT NULL;

ALTER TABLE public.deals ALTER COLUMN user_id SET DEFAULT auth.uid();
ALTER TABLE public.agent_memory ALTER COLUMN user_id SET DEFAULT auth.uid();

CREATE INDEX IF NOT EXISTS idx_deals_user_id ON public.deals(user_id);
CREATE INDEX IF NOT EXISTS idx_agent_memory_user_id ON public.agent_memory(user_id);

-- 2. RLS -------------------------------------------------------------------

ALTER TABLE public.agent_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_jobs ENABLE ROW LEVEL SECURITY;

-- Drop EVERY existing policy on deals / agent_memory (names vary across earlier migrations).
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('deals', 'agent_memory')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- agent_memory
CREATE POLICY "agent_memory_select_own"
  ON public.agent_memory FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid())));

CREATE POLICY "agent_memory_insert_own"
  ON public.agent_memory FOR INSERT
  TO authenticated
  WITH CHECK ((user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))) AND (contact_id IS NULL OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))));

CREATE POLICY "agent_memory_update_own"
  ON public.agent_memory FOR UPDATE
  TO authenticated
  USING (user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))) AND (contact_id IS NULL OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))));

CREATE POLICY "agent_memory_delete_own"
  ON public.agent_memory FOR DELETE
  TO authenticated
  USING (user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid())));

-- deals
CREATE POLICY "deals_select_own"
  ON public.deals FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid())));

CREATE POLICY "deals_insert_own"
  ON public.deals FOR INSERT
  TO authenticated
  WITH CHECK ((user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))) AND (contact_id IS NULL OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))));

CREATE POLICY "deals_update_own"
  ON public.deals FOR UPDATE
  TO authenticated
  USING (user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid())))
  WITH CHECK ((user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))) AND (contact_id IS NULL OR contact_id IN (select id from public.contacts where user_id = (select auth.uid()))));

CREATE POLICY "deals_delete_own"
  ON public.deals FOR DELETE
  TO authenticated
  USING (user_id = (select auth.uid()) OR contact_id IN (select id from public.contacts where user_id = (select auth.uid())));

