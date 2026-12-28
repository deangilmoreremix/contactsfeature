-- [app: contactsfeature] SmartCRM migration: create contact ai result tables. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Contact AI result tables

  The Netlify AI functions persist their results to these tables, but no migration
  created them, so every insert failed silently.

  1. New tables (all owned by the calling user via user_id DEFAULT auth.uid()):
     contact_insights, communication_optimizations, deal_health_analyses,
     discovery_questions, sales_forecasts, lead_nurturing_strategies
  2. Security
     - RLS enabled on every table
     - Separate SELECT / INSERT / UPDATE / DELETE policies scoped to auth.uid()
  3. Notes
     - Guards use IF NOT EXISTS so the migration is safe to re-run.
     - user_id defaults to auth.uid(), so functions that use a per-request user
       client need no code change to satisfy the INSERT policy.
*/

CREATE TABLE IF NOT EXISTS contact_insights (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  insight_type text,
  title text,
  description text,
  confidence numeric,
  impact text,
  actionable boolean DEFAULT false,
  suggested_actions jsonb DEFAULT '[]'::jsonb,
  data_points jsonb DEFAULT '[]'::jsonb,
  ai_provider text DEFAULT 'openai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_contact_insights_user_id ON contact_insights(user_id);
CREATE INDEX IF NOT EXISTS idx_contact_insights_contact_id ON contact_insights(contact_id);

ALTER TABLE contact_insights ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_insights' AND policyname = 'contact_insights_select_own') THEN
    CREATE POLICY "contact_insights_select_own" ON contact_insights FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_insights' AND policyname = 'contact_insights_insert_own') THEN
    CREATE POLICY "contact_insights_insert_own" ON contact_insights FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_insights' AND policyname = 'contact_insights_update_own') THEN
    CREATE POLICY "contact_insights_update_own" ON contact_insights FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'contact_insights' AND policyname = 'contact_insights_delete_own') THEN
    CREATE POLICY "contact_insights_delete_own" ON contact_insights FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS communication_optimizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  optimization_type text,
  optimal_timing jsonb,
  communication_style jsonb,
  channel_preferences jsonb,
  recommendations jsonb,
  ai_provider text DEFAULT 'openai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_communication_optimizations_user_id ON communication_optimizations(user_id);
CREATE INDEX IF NOT EXISTS idx_communication_optimizations_contact_id ON communication_optimizations(contact_id);

ALTER TABLE communication_optimizations ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'communication_optimizations' AND policyname = 'communication_optimizations_select_own') THEN
    CREATE POLICY "communication_optimizations_select_own" ON communication_optimizations FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'communication_optimizations' AND policyname = 'communication_optimizations_insert_own') THEN
    CREATE POLICY "communication_optimizations_insert_own" ON communication_optimizations FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'communication_optimizations' AND policyname = 'communication_optimizations_update_own') THEN
    CREATE POLICY "communication_optimizations_update_own" ON communication_optimizations FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'communication_optimizations' AND policyname = 'communication_optimizations_delete_own') THEN
    CREATE POLICY "communication_optimizations_delete_own" ON communication_optimizations FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS deal_health_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  deal_id uuid REFERENCES cf_deals(id) ON DELETE CASCADE,
  analysis_depth text,
  health_score numeric,
  risk_level text,
  recommendations jsonb,
  next_actions jsonb,
  health_trends jsonb,
  ai_provider text DEFAULT 'openai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deal_health_analyses_user_id ON deal_health_analyses(user_id);
CREATE INDEX IF NOT EXISTS idx_deal_health_analyses_deal_id ON deal_health_analyses(deal_id);

ALTER TABLE deal_health_analyses ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deal_health_analyses' AND policyname = 'deal_health_analyses_select_own') THEN
    CREATE POLICY "deal_health_analyses_select_own" ON deal_health_analyses FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deal_health_analyses' AND policyname = 'deal_health_analyses_insert_own') THEN
    CREATE POLICY "deal_health_analyses_insert_own" ON deal_health_analyses FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deal_health_analyses' AND policyname = 'deal_health_analyses_update_own') THEN
    CREATE POLICY "deal_health_analyses_update_own" ON deal_health_analyses FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'deal_health_analyses' AND policyname = 'deal_health_analyses_delete_own') THEN
    CREATE POLICY "deal_health_analyses_delete_own" ON deal_health_analyses FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS discovery_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  question_type text,
  questions jsonb,
  meeting_context text,
  ai_provider text DEFAULT 'openai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_discovery_questions_user_id ON discovery_questions(user_id);
CREATE INDEX IF NOT EXISTS idx_discovery_questions_contact_id ON discovery_questions(contact_id);

ALTER TABLE discovery_questions ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'discovery_questions' AND policyname = 'discovery_questions_select_own') THEN
    CREATE POLICY "discovery_questions_select_own" ON discovery_questions FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'discovery_questions' AND policyname = 'discovery_questions_insert_own') THEN
    CREATE POLICY "discovery_questions_insert_own" ON discovery_questions FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'discovery_questions' AND policyname = 'discovery_questions_update_own') THEN
    CREATE POLICY "discovery_questions_update_own" ON discovery_questions FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'discovery_questions' AND policyname = 'discovery_questions_delete_own') THEN
    CREATE POLICY "discovery_questions_delete_own" ON discovery_questions FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sales_forecasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  prediction_type text,
  timeframe text,
  conversion_probability numeric,
  expected_value numeric,
  optimal_actions jsonb,
  risk_factors jsonb,
  ai_provider text DEFAULT 'openai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_forecasts_user_id ON sales_forecasts(user_id);
CREATE INDEX IF NOT EXISTS idx_sales_forecasts_contact_id ON sales_forecasts(contact_id);

ALTER TABLE sales_forecasts ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sales_forecasts' AND policyname = 'sales_forecasts_select_own') THEN
    CREATE POLICY "sales_forecasts_select_own" ON sales_forecasts FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sales_forecasts' AND policyname = 'sales_forecasts_insert_own') THEN
    CREATE POLICY "sales_forecasts_insert_own" ON sales_forecasts FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sales_forecasts' AND policyname = 'sales_forecasts_update_own') THEN
    CREATE POLICY "sales_forecasts_update_own" ON sales_forecasts FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sales_forecasts' AND policyname = 'sales_forecasts_delete_own') THEN
    CREATE POLICY "sales_forecasts_delete_own" ON sales_forecasts FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS lead_nurturing_strategies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  nurture_strategy text,
  nurture_sequence jsonb,
  content_calendar jsonb,
  engagement_triggers jsonb,
  success_metrics jsonb,
  ai_provider text DEFAULT 'openai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lead_nurturing_strategies_user_id ON lead_nurturing_strategies(user_id);
CREATE INDEX IF NOT EXISTS idx_lead_nurturing_strategies_contact_id ON lead_nurturing_strategies(contact_id);

ALTER TABLE lead_nurturing_strategies ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'lead_nurturing_strategies' AND policyname = 'lead_nurturing_strategies_select_own') THEN
    CREATE POLICY "lead_nurturing_strategies_select_own" ON lead_nurturing_strategies FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'lead_nurturing_strategies' AND policyname = 'lead_nurturing_strategies_insert_own') THEN
    CREATE POLICY "lead_nurturing_strategies_insert_own" ON lead_nurturing_strategies FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'lead_nurturing_strategies' AND policyname = 'lead_nurturing_strategies_update_own') THEN
    CREATE POLICY "lead_nurturing_strategies_update_own" ON lead_nurturing_strategies FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'lead_nurturing_strategies' AND policyname = 'lead_nurturing_strategies_delete_own') THEN
    CREATE POLICY "lead_nurturing_strategies_delete_own" ON lead_nurturing_strategies FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;
