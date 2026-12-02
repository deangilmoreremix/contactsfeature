/*
  # Media, memory and heatmap backends (voice, video, deal risk, agent memory)

  Supports the Netlify functions voice-agent, video-agent, deal-heatmap, mood-preview, memory-get.

  1. New columns (all IF NOT EXISTS, nullable, no data rewrite)
    - `voice_jobs`: audio_mime, mood, error
    - `video_jobs`: video_url, mood, error
    - `deals`: risk_reason, next_action, risk_factors (jsonb), risk_updated_at

  2. Job status values used by the backends (status is free text, no constraint change)
    - voice_jobs: pending | processing | ready | needs_provider | sent | failed
    - video_jobs: pending | processing | needs_provider | ready | failed

  3. Security (RLS)
    - `agent_memory` and `deals` previously had a permissive `USING (true)` policy for every
      authenticated user, so any signed-in user could read or edit every tenant's memory and deals.
      That policy is replaced by separate SELECT / INSERT / UPDATE / DELETE policies that require the
      parent contact to belong to auth.uid() (contacts.user_id).
    - Rows whose contact_id is NULL (deals only) have no owner and are no longer visible to
      authenticated users; the service role (Netlify functions, edge functions) is unaffected.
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

-- 2. RLS -------------------------------------------------------------------

ALTER TABLE public.agent_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_jobs ENABLE ROW LEVEL SECURITY;

-- agent_memory: drop every permissive/legacy policy name that may exist, then re-create per operation
DROP POLICY IF EXISTS "service_role_all" ON public.agent_memory;
DROP POLICY IF EXISTS "Users can view agent memory" ON public.agent_memory;
DROP POLICY IF EXISTS "Users can manage agent memory" ON public.agent_memory;
DROP POLICY IF EXISTS "Authenticated users can access agent memory" ON public.agent_memory;
DROP POLICY IF EXISTS "Users can view memory for their contacts" ON public.agent_memory;
DROP POLICY IF EXISTS "Users can create memory for their contacts" ON public.agent_memory;
DROP POLICY IF EXISTS "Users can update memory for their contacts" ON public.agent_memory;
DROP POLICY IF EXISTS "Users can delete memory for their contacts" ON public.agent_memory;

CREATE POLICY "Users can view memory for their contacts"
  ON public.agent_memory FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = agent_memory.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

CREATE POLICY "Users can create memory for their contacts"
  ON public.agent_memory FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = agent_memory.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

CREATE POLICY "Users can update memory for their contacts"
  ON public.agent_memory FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = agent_memory.contact_id
      AND c.user_id = (select auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = agent_memory.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

CREATE POLICY "Users can delete memory for their contacts"
  ON public.agent_memory FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = agent_memory.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

-- deals: same ownership model
DROP POLICY IF EXISTS "service_role_all" ON public.deals;
DROP POLICY IF EXISTS "Users can view deals" ON public.deals;
DROP POLICY IF EXISTS "Users can manage deals" ON public.deals;
DROP POLICY IF EXISTS "Authenticated users can access deals" ON public.deals;
DROP POLICY IF EXISTS "Users can view deals for their contacts" ON public.deals;
DROP POLICY IF EXISTS "Users can create deals for their contacts" ON public.deals;
DROP POLICY IF EXISTS "Users can update deals for their contacts" ON public.deals;
DROP POLICY IF EXISTS "Users can delete deals for their contacts" ON public.deals;

CREATE POLICY "Users can view deals for their contacts"
  ON public.deals FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = deals.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

CREATE POLICY "Users can create deals for their contacts"
  ON public.deals FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = deals.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

CREATE POLICY "Users can update deals for their contacts"
  ON public.deals FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = deals.contact_id
      AND c.user_id = (select auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = deals.contact_id
      AND c.user_id = (select auth.uid())
    )
  );

CREATE POLICY "Users can delete deals for their contacts"
  ON public.deals FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = deals.contact_id
      AND c.user_id = (select auth.uid())
    )
  );
