-- [app: contactsfeature] SmartCRM migration: product intelligence tables. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Product intelligence CRM tables

  Backs the `crm-integration` Netlify function (Product Intelligence -> CRM setup).

  1. New tables (all owned by the calling user, user_id DEFAULT auth.uid())
     - crm_products: product records created from an analysis
     - crm_sales_opportunities: opportunities linked to a product (generated content stored as jsonb)
     - crm_automated_workflows: ordered workflow steps (jsonb) with recorded status/timestamps
  2. Security
     - RLS enabled on every table
     - Separate SELECT / INSERT / UPDATE / DELETE policies scoped to auth.uid()
  3. Notes
     - Workflow step status is a record only; no external action is performed by the platform.
     - Guards use IF NOT EXISTS so the migration is safe to re-run.
*/

CREATE TABLE IF NOT EXISTS crm_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  category text,
  description text,
  pricing jsonb,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  target_market text,
  competitors jsonb NOT NULL DEFAULT '[]'::jsonb,
  analysis_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS crm_sales_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES crm_products(id) ON DELETE CASCADE,
  contact_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  value numeric NOT NULL DEFAULT 0,
  probability numeric NOT NULL DEFAULT 0,
  stage text NOT NULL DEFAULT 'prospecting',
  expected_close_date timestamptz,
  generated_content jsonb,
  analysis_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS crm_automated_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL REFERENCES crm_sales_opportunities(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'completed', 'paused')),
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  current_step integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_crm_products_user_id ON crm_products(user_id);
CREATE INDEX IF NOT EXISTS idx_crm_sales_opportunities_user_id ON crm_sales_opportunities(user_id);
CREATE INDEX IF NOT EXISTS idx_crm_sales_opportunities_product_id ON crm_sales_opportunities(product_id);
CREATE INDEX IF NOT EXISTS idx_crm_automated_workflows_user_id ON crm_automated_workflows(user_id);
CREATE INDEX IF NOT EXISTS idx_crm_automated_workflows_opportunity_id ON crm_automated_workflows(opportunity_id);

ALTER TABLE crm_products ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_products' AND policyname = 'crm_products_select_own') THEN
    CREATE POLICY "crm_products_select_own" ON crm_products FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_products' AND policyname = 'crm_products_insert_own') THEN
    CREATE POLICY "crm_products_insert_own" ON crm_products FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_products' AND policyname = 'crm_products_update_own') THEN
    CREATE POLICY "crm_products_update_own" ON crm_products FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_products' AND policyname = 'crm_products_delete_own') THEN
    CREATE POLICY "crm_products_delete_own" ON crm_products FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

ALTER TABLE crm_sales_opportunities ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_sales_opportunities' AND policyname = 'crm_sales_opportunities_select_own') THEN
    CREATE POLICY "crm_sales_opportunities_select_own" ON crm_sales_opportunities FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_sales_opportunities' AND policyname = 'crm_sales_opportunities_insert_own') THEN
    CREATE POLICY "crm_sales_opportunities_insert_own" ON crm_sales_opportunities FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_sales_opportunities' AND policyname = 'crm_sales_opportunities_update_own') THEN
    CREATE POLICY "crm_sales_opportunities_update_own" ON crm_sales_opportunities FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_sales_opportunities' AND policyname = 'crm_sales_opportunities_delete_own') THEN
    CREATE POLICY "crm_sales_opportunities_delete_own" ON crm_sales_opportunities FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

ALTER TABLE crm_automated_workflows ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_automated_workflows' AND policyname = 'crm_automated_workflows_select_own') THEN
    CREATE POLICY "crm_automated_workflows_select_own" ON crm_automated_workflows FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_automated_workflows' AND policyname = 'crm_automated_workflows_insert_own') THEN
    CREATE POLICY "crm_automated_workflows_insert_own" ON crm_automated_workflows FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_automated_workflows' AND policyname = 'crm_automated_workflows_update_own') THEN
    CREATE POLICY "crm_automated_workflows_update_own" ON crm_automated_workflows FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'crm_automated_workflows' AND policyname = 'crm_automated_workflows_delete_own') THEN
    CREATE POLICY "crm_automated_workflows_delete_own" ON crm_automated_workflows FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));
  END IF;
END $$;

