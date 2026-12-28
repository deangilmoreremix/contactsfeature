-- [app: contactsfeature] SmartCRM migration: tighten remaining USING (true) policies for authenticated users.
/*
  # Tighten remaining permissive RLS policies

  Found by replaying the full chain on a scratch database and listing pg_policies:
  after 20260302011907 these `FOR ALL ... USING (true) WITH CHECK (true)` policies for `authenticated`
  were still present, which on a shared Supabase project lets every signed-in user of ANY app read and
  write this app's rows:

  - agent_threads / autopilot_state: 20260302011907 tried to drop "Authenticated users can access
    agent threads" / "... autopilot state" under slightly different names (underscore vs space), so the
    permissive policy survived next to the new owner policies. Dropped here by their real names.
  - cf_deals, cf_calendar_events, agent_memory: replaced by owner policies (separate SELECT / INSERT /
    UPDATE / DELETE) that check ownership through cf_contacts.user_id = auth.uid().
  - outbound_agents, playbooks: global configuration with no owner column and no client-side access in
    the app (netlify functions use the service role, which bypasses RLS) -> no client policy at all.
  - tooltip_categories / tooltip_configurations: authenticated write access removed; the existing public
    read policies for active tooltips stay. Writes go through the service role.

  Also revokes the default-privilege grants `anon` received on this app's tables (see bottom).

  Idempotent (DROP POLICY IF EXISTS before every CREATE POLICY, all on this app's own tables).
*/

DROP POLICY IF EXISTS "Authenticated users can access agent threads" ON public.agent_threads;
DROP POLICY IF EXISTS "Authenticated users can access autopilot state" ON public.autopilot_state;

DROP POLICY IF EXISTS "Authenticated users can access deals" ON public.cf_deals;
DROP POLICY IF EXISTS "Authenticated users can access calendar events" ON public.cf_calendar_events;
DROP POLICY IF EXISTS "Authenticated users can access agent memory" ON public.agent_memory;
DROP POLICY IF EXISTS "Authenticated users can access outbound agents" ON public.outbound_agents;
DROP POLICY IF EXISTS "Authenticated users can access playbooks" ON public.playbooks;
DROP POLICY IF EXISTS "Authenticated users can access tooltip categories" ON public.tooltip_categories;
DROP POLICY IF EXISTS "Authenticated users can access tooltip configs" ON public.tooltip_configurations;

DROP POLICY IF EXISTS "Users can select own deals" ON public.cf_deals;
CREATE POLICY "Users can select own deals" ON public.cf_deals
  FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_deals.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can insert own deals" ON public.cf_deals;
CREATE POLICY "Users can insert own deals" ON public.cf_deals
  FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_deals.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can update own deals" ON public.cf_deals;
CREATE POLICY "Users can update own deals" ON public.cf_deals
  FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_deals.contact_id AND c.user_id = (select auth.uid()))) WITH CHECK (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_deals.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can delete own deals" ON public.cf_deals;
CREATE POLICY "Users can delete own deals" ON public.cf_deals
  FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_deals.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can select own calendar events" ON public.cf_calendar_events;
CREATE POLICY "Users can select own calendar events" ON public.cf_calendar_events
  FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_calendar_events.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can insert own calendar events" ON public.cf_calendar_events;
CREATE POLICY "Users can insert own calendar events" ON public.cf_calendar_events
  FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_calendar_events.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can update own calendar events" ON public.cf_calendar_events;
CREATE POLICY "Users can update own calendar events" ON public.cf_calendar_events
  FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_calendar_events.contact_id AND c.user_id = (select auth.uid()))) WITH CHECK (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_calendar_events.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can delete own calendar events" ON public.cf_calendar_events;
CREATE POLICY "Users can delete own calendar events" ON public.cf_calendar_events
  FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = cf_calendar_events.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can select own agent memory" ON public.agent_memory;
CREATE POLICY "Users can select own agent memory" ON public.agent_memory
  FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = agent_memory.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can insert own agent memory" ON public.agent_memory;
CREATE POLICY "Users can insert own agent memory" ON public.agent_memory
  FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = agent_memory.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can update own agent memory" ON public.agent_memory;
CREATE POLICY "Users can update own agent memory" ON public.agent_memory
  FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = agent_memory.contact_id AND c.user_id = (select auth.uid()))) WITH CHECK (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = agent_memory.contact_id AND c.user_id = (select auth.uid())));

DROP POLICY IF EXISTS "Users can delete own agent memory" ON public.agent_memory;
CREATE POLICY "Users can delete own agent memory" ON public.agent_memory
  FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.cf_contacts c WHERE c.id = agent_memory.contact_id AND c.user_id = (select auth.uid())));


-- ---------------------------------------------------------------------------
-- anon role: Supabase default privileges give `anon` ALL on every new public table (including TRUNCATE,
-- which RLS does not cover). None of this app's tables is meant to be used by anon, except read access to
-- the two tooltip tables (public read policy for active tooltips). Revoke everything else, on this app's
-- own tables only.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cf_contacts', 'cf_deals', 'cf_activities', 'cf_calendar_events', 'cf_tasks', 'cf_notes', 'cf_generated_images', 'cf_voice_jobs', 'cf_ai_usage_logs', 'video_jobs', 'agent_metadata', 'agent_metadata_backup_pre_gpt52', 'agent_runs', 'agent_logs', 'agent_memory', 'agent_threads', 'autopilot_state', 'autopilot_logs', 'adaptive_playbooks', 'communication_optimizations', 'contact_agent_settings', 'contact_attachments', 'contact_automations', 'contact_files', 'contact_insights', 'contact_journey_events', 'contact_playbook_runs', 'contact_timeline', 'crm_automated_workflows', 'crm_products', 'crm_sales_opportunities', 'custom_field_definitions', 'custom_field_values', 'custom_prompts', 'dashboard_widget_layouts', 'deal_health_analyses', 'discovery_questions', 'email_analyses', 'email_compositions', 'email_templates', 'emails', 'kanban_column_configs', 'kanban_configs', 'lead_nurturing_strategies', 'outbound_agents', 'playbooks', 'product_ai_enrichments', 'product_ai_suggestions', 'product_contact_matches', 'product_drafts', 'prompt_generation_logs', 'sales_forecasts', 'sdr_agent_performance', 'sdr_campaign_templates', 'sdr_campaigns', 'sdr_user_preferences', 'table_column_preferences', 'timeline_view_preferences', 'tooltip_categories', 'tooltip_configurations', 'user_ai_keys', 'user_ai_settings', 'user_email_keys', 'user_email_settings', 'user_products', 'user_view_preferences', 'view_filters', 'view_preferences', 'view_presets'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t);
    END IF;
  END LOOP;
END $$;

GRANT SELECT ON public.tooltip_categories TO anon;
GRANT SELECT ON public.tooltip_configurations TO anon;

-- ---------------------------------------------------------------------------
-- SECURITY DEFINER RPC helpers (cf_write_score, cf_save_activity, cf_update_contact_status,
-- cf_rpc_compute_deal_risk) bypass RLS and have no ownership check. They were executable by anon and
-- authenticated (Supabase default EXECUTE grants), i.e. any caller could write any contact. Server code
-- calls them with the service role, so limit EXECUTE to service_role. (cf_create_crm_setup is
-- SECURITY INVOKER with its own grants in 20261216000100 and is left alone.)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.cf_write_score(uuid, integer)',
    'public.cf_save_activity(uuid, jsonb)',
    'public.cf_update_contact_status(uuid, text)',
    'public.cf_rpc_compute_deal_risk(uuid)'
  ] LOOP
    IF to_regprocedure(f) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END $$;
