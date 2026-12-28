-- [app: contactsfeature] SmartCRM migration: contact automations and storage. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Contact automations, playbook runs, agent-settings uniqueness and contact-files storage

  1. New tables
    - `contact_automations` - per-contact automation rules created in the Automation panel
      (id, user_id, contact_id, name, description, category, tags, trigger jsonb, actions jsonb,
      enabled, stats jsonb, created_at, updated_at)
    - `contact_playbook_runs` - real playbook progress per contact
      (id, user_id, contact_id, playbook_id text, completed_phases int[], status, started_at,
      completed_at, created_at, updated_at); unique (contact_id, playbook_id)

  2. Changes to existing tables
    - `contact_agent_settings`: remove duplicate rows (keep the newest per contact_id) and add a
      UNIQUE index on contact_id so `upsert(..., { onConflict: 'contact_id' })` works
      (previously failed with Postgres error 42P10).

  3. Storage
    - Creates the `contact-files` bucket used by fileStorage.service.ts (public bucket, matching
      `contact-attachments`; object paths are `contacts/<contact_id>/<random>-<file name>`).
    - storage.objects policies for the bucket: only the owner of the contact referenced by the
      second path segment may upload, update, delete or list objects.

  4. Security
    - RLS enabled on both new tables, separate SELECT / INSERT / UPDATE / DELETE policies
      scoped to `user_id = auth.uid()` and to contacts owned by the caller.
*/

-- ---------------------------------------------------------------------------
-- contact_automations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contact_automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.cf_contacts(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text,
  tags text[] NOT NULL DEFAULT '{}',
  trigger jsonb NOT NULL DEFAULT '{}'::jsonb,
  actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled boolean NOT NULL DEFAULT false,
  stats jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS contact_automations_user_contact_idx
  ON public.contact_automations (user_id, contact_id);

ALTER TABLE public.contact_automations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own contact automations" ON public.contact_automations;
CREATE POLICY "Users can view own contact automations"
  ON public.contact_automations FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

DROP POLICY IF EXISTS "Users can insert own contact automations" ON public.contact_automations;
CREATE POLICY "Users can insert own contact automations"
  ON public.contact_automations FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id = contact_automations.contact_id
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "Users can update own contact automations" ON public.contact_automations;
CREATE POLICY "Users can update own contact automations"
  ON public.contact_automations FOR UPDATE
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (
    user_id = (select auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id = contact_automations.contact_id
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "Users can delete own contact automations" ON public.contact_automations;
CREATE POLICY "Users can delete own contact automations"
  ON public.contact_automations FOR DELETE
  TO authenticated
  USING (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- contact_playbook_runs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contact_playbook_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.cf_contacts(id) ON DELETE CASCADE,
  playbook_id text NOT NULL,
  completed_phases int[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_playbook_runs_contact_playbook_key UNIQUE (contact_id, playbook_id)
);

CREATE INDEX IF NOT EXISTS contact_playbook_runs_user_idx
  ON public.contact_playbook_runs (user_id);

ALTER TABLE public.contact_playbook_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own playbook runs" ON public.contact_playbook_runs;
CREATE POLICY "Users can view own playbook runs"
  ON public.contact_playbook_runs FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

DROP POLICY IF EXISTS "Users can insert own playbook runs" ON public.contact_playbook_runs;
CREATE POLICY "Users can insert own playbook runs"
  ON public.contact_playbook_runs FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id = contact_playbook_runs.contact_id
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "Users can update own playbook runs" ON public.contact_playbook_runs;
CREATE POLICY "Users can update own playbook runs"
  ON public.contact_playbook_runs FOR UPDATE
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (
    user_id = (select auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id = contact_playbook_runs.contact_id
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS "Users can delete own playbook runs" ON public.contact_playbook_runs;
CREATE POLICY "Users can delete own playbook runs"
  ON public.contact_playbook_runs FOR DELETE
  TO authenticated
  USING (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- contact_agent_settings: one row per contact (required by upsert onConflict 'contact_id')
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.contact_agent_settings') IS NOT NULL THEN
    -- Keep the newest row per contact_id, delete the rest.
    DELETE FROM public.contact_agent_settings s
    USING (
      SELECT id,
             row_number() OVER (
               PARTITION BY contact_id
               ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST, id DESC
             ) AS rn
      FROM public.contact_agent_settings
    ) ranked
    WHERE s.id = ranked.id AND ranked.rn > 1;

    CREATE UNIQUE INDEX IF NOT EXISTS contact_agent_settings_contact_id_key
      ON public.contact_agent_settings (contact_id);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- contact-files storage bucket (used by src/services/fileStorage.service.ts)
-- Object path convention: contacts/<contact_id>/<timestamp>-<random>-<file name>
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'contact-files',
  'contact-files',
  true,
  10485760,
  ARRAY[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp'
  ]
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS cf_contact_files_owner_view_legacy ON storage.objects;
CREATE POLICY cf_contact_files_owner_view_legacy
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = 'contacts'
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2]
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS cf_contact_files_owner_upload_legacy ON storage.objects;
CREATE POLICY cf_contact_files_owner_upload_legacy
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = 'contacts'
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2]
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS cf_contact_files_owner_update_legacy ON storage.objects;
CREATE POLICY cf_contact_files_owner_update_legacy
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = 'contacts'
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2]
        AND c.user_id = (select auth.uid())
    )
  )
  WITH CHECK (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = 'contacts'
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2]
        AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS cf_contact_files_owner_delete_legacy ON storage.objects;
CREATE POLICY cf_contact_files_owner_delete_legacy
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = 'contacts'
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2]
        AND c.user_id = (select auth.uid())
    )
  );
