/*
  # Per-user AI panel settings and agent log indexes

  1. Changes
    - `user_ai_settings`
      - Created if missing (it was only ever created inside the GPT-5.2 upgrade migration)
      - New column `settings` (jsonb, NOT NULL, default '{}') holding UI preferences that previously only lived in the
        browser: `ai_settings` (AISettingsPanel), `sdr_autopilot_settings` (SDRAutopilotSettings) and
        `agent_control` (AgentControlPanel via the save-agent-settings function)
      - One row per user: unique index on `user_id` (only added when no unique index on user_id exists yet)
      - Missing RLS policies are added per command (SELECT / INSERT / UPDATE / DELETE, never FOR ALL), keyed on
        auth.uid() = user_id. A policy is only created when the table has none for that command, so existing
        policies are not duplicated.
    - `agent_logs`, `agent_runs`: composite (user_id, created_at DESC) indexes for the get-agent-logs function

  2. Security
    - RLS stays enabled on user_ai_settings; no policy grants access to another user's row.

  3. Notes
    - Idempotent: safe to run more than once. Nothing is dropped or rewritten.
*/

CREATE TABLE IF NOT EXISTS public.user_ai_settings (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  smartcrm_model text DEFAULT 'gpt-6.2-astra',
  smartcrm_fast_model text DEFAULT 'gpt-6-luna',
  smartcrm_thinking_model text DEFAULT 'gpt-6.2-astra',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.user_ai_settings ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;

-- One settings row per user (the original table already has UNIQUE(user_id); only add one when it is missing).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    WHERE i.indrelid = 'public.user_ai_settings'::regclass
      AND i.indisunique
      AND i.indnatts = 1
      AND a.attname = 'user_id'
  ) THEN
    CREATE UNIQUE INDEX user_ai_settings_user_id_key ON public.user_ai_settings (user_id);
  END IF;
END $$;

ALTER TABLE public.user_ai_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_ai_settings' AND cmd = 'SELECT') THEN
    CREATE POLICY "Users can view their own AI settings"
      ON public.user_ai_settings FOR SELECT
      TO authenticated
      USING ((select auth.uid()) = user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_ai_settings' AND cmd = 'INSERT') THEN
    CREATE POLICY "Users can insert their own AI settings"
      ON public.user_ai_settings FOR INSERT
      TO authenticated
      WITH CHECK ((select auth.uid()) = user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_ai_settings' AND cmd = 'UPDATE') THEN
    CREATE POLICY "Users can update their own AI settings"
      ON public.user_ai_settings FOR UPDATE
      TO authenticated
      USING ((select auth.uid()) = user_id)
      WITH CHECK ((select auth.uid()) = user_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_ai_settings' AND cmd = 'DELETE') THEN
    CREATE POLICY "Users can delete their own AI settings"
      ON public.user_ai_settings FOR DELETE
      TO authenticated
      USING ((select auth.uid()) = user_id);
  END IF;
END $$;

-- get-agent-logs reads the newest rows for one user.
DO $$
BEGIN
  IF to_regclass('public.agent_logs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_agent_logs_user_created ON public.agent_logs (user_id, created_at DESC);
  END IF;
  IF to_regclass('public.agent_runs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_agent_runs_user_created ON public.agent_runs (user_id, created_at DESC);
  END IF;
END $$;
