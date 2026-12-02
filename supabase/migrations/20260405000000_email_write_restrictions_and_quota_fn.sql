/*
  # Email write restrictions, atomic AI quota function, inbound de-duplication

  1. Problem
    - The `emails` INSERT/UPDATE RLS policies (20260302011907) let any authenticated user write ANY status
      (including 'queued') and ANY to_email through PostgREST. process-email-queue.js then delivers queued rows
      through the platform's Resend/SendGrid account, so a user could send phishing mail to arbitrary recipients.

  2. Changes
    - `emails`: every existing INSERT / UPDATE / ALL policy is dropped and replaced by
        * INSERT  - only rows with status = 'draft', is_inbound = false, user_id NULL or = auth.uid(),
                    for a contact owned by auth.uid(), and to_email NULL or equal to that contact's email
        * UPDATE  - only rows that are currently 'draft' AND remain 'draft' (same conditions in WITH CHECK)
        * DELETE  - own draft rows only
        * SELECT  - own rows (kept / re-created)
      Only the service role (which bypasses RLS) can set 'queued' / 'sending' / 'sent' / 'failed' / 'received'.
      Browser code must go through netlify/functions/send-contact-email.js to queue an email.
    - `ai_usage_quota` (user_id, day, count) created IF NOT EXISTS (same definition as 20260404 so ordering is safe)
      with RLS enabled and NO policies: only the service role touches it.
    - `consume_ai_quota_for(p_user uuid, p_limit int) RETURNS boolean`: atomic "increment if below limit" used by the
      Netlify functions (SECURITY DEFINER, EXECUTE granted to service_role only).
    - Unique partial index on emails (contact_id, message_id) WHERE is_inbound, so a replayed inbound webhook cannot
      create the same message twice (created only if existing data has no duplicates; a notice is raised otherwise).
    - `contact_agent_settings.auto_send` (boolean, default false): autopilot saves the first touch as a draft unless
      this is explicitly enabled.

  3. Notes
    - autopilot duplicate/rate guard: `emails` has no follow_up_count / stage columns, so a unique index on
      (autopilot_state_id, stage, follow_up_count) is not possible; trigger-autopilot.js instead claims each step with a
      compare-and-set UPDATE on autopilot_state (current_stage + follow_up_count).
    - Idempotent: safe to run more than once.
*/

-- ---------------------------------------------------------------------------
-- 1. emails: end users may only write drafts addressed to their own contact
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  pol record;
BEGIN
  IF to_regclass('public.emails') IS NULL THEN
    RAISE NOTICE 'public.emails does not exist; skipping email policies';
    RETURN;
  END IF;

  ALTER TABLE public.emails ENABLE ROW LEVEL SECURITY;

  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'emails' AND cmd IN ('INSERT', 'UPDATE', 'ALL', 'DELETE')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.emails', pol.policyname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'emails' AND cmd = 'SELECT'
  ) THEN
    CREATE POLICY "Users can select own emails"
      ON public.emails FOR SELECT TO authenticated
      USING (
        EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid())
      );
  END IF;

  CREATE POLICY "Users can insert own draft emails"
    ON public.emails FOR INSERT TO authenticated
    WITH CHECK (
      emails.status = 'draft'
      AND COALESCE(emails.is_inbound, false) = false
      AND (emails.user_id IS NULL OR emails.user_id = auth.uid())
      AND EXISTS (
        SELECT 1 FROM public.contacts c
        WHERE c.id = emails.contact_id
          AND c.user_id = auth.uid()
          AND (emails.to_email IS NULL OR lower(emails.to_email) = lower(c.email))
      )
    );

  CREATE POLICY "Users can update own draft emails"
    ON public.emails FOR UPDATE TO authenticated
    USING (
      emails.status = 'draft'
      AND COALESCE(emails.is_inbound, false) = false
      AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid())
    )
    WITH CHECK (
      emails.status = 'draft'
      AND COALESCE(emails.is_inbound, false) = false
      AND (emails.user_id IS NULL OR emails.user_id = auth.uid())
      AND EXISTS (
        SELECT 1 FROM public.contacts c
        WHERE c.id = emails.contact_id
          AND c.user_id = auth.uid()
          AND (emails.to_email IS NULL OR lower(emails.to_email) = lower(c.email))
      )
    );

  CREATE POLICY "Users can delete own draft emails"
    ON public.emails FOR DELETE TO authenticated
    USING (
      emails.status = 'draft'
      AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid())
    );
END $$;

-- ---------------------------------------------------------------------------
-- 2. Daily AI quota (service role only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_usage_quota (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date),
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

ALTER TABLE public.ai_usage_quota ENABLE ROW LEVEL SECURITY;

-- Atomically consumes one unit of today's quota. Returns true when the unit was granted, false when the limit is reached.
CREATE OR REPLACE FUNCTION public.consume_ai_quota_for(p_user uuid, p_limit int)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count int;
BEGIN
  IF p_user IS NULL OR p_limit IS NULL OR p_limit <= 0 THEN
    RETURN false;
  END IF;

  INSERT INTO public.ai_usage_quota AS q (user_id, day, count)
  VALUES (p_user, (now() AT TIME ZONE 'utc')::date, 1)
  ON CONFLICT (user_id, day)
  DO UPDATE SET count = q.count + 1
  WHERE q.count < p_limit
  RETURNING q.count INTO v_count;

  RETURN v_count IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota_for(uuid, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_ai_quota_for(uuid, int) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota_for(uuid, int) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Inbound email de-duplication (provider message id per contact)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.emails') IS NOT NULL THEN
    BEGIN
      CREATE UNIQUE INDEX IF NOT EXISTS emails_inbound_message_id_uniq
        ON public.emails (contact_id, message_id)
        WHERE is_inbound = true AND message_id IS NOT NULL;
    EXCEPTION WHEN unique_violation THEN
      RAISE NOTICE 'emails_inbound_message_id_uniq not created: duplicate inbound message ids exist; de-duplicate and re-run';
    END;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Explicit opt-in for autopilot auto-send
-- ---------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.contact_agent_settings
  ADD COLUMN IF NOT EXISTS auto_send boolean NOT NULL DEFAULT false;
