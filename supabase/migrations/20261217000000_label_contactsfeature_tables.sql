-- [app: contactsfeature] Label every table this app owns with COMMENT ON TABLE '[app: contactsfeature] ...'.
/*
  # Label contactsfeature (SmartCRM) tables on the shared Supabase project

  Sets `COMMENT ON TABLE public.<t> IS '[app: contactsfeature] <what it is>'` for every table the
  SmartCRM migration chain creates, so the tables can be told apart from other apps' tables.

  - Idempotent: re-running just rewrites the same comments.
  - Tables that do not exist are skipped (to_regclass guard).
  - A table whose existing comment is non-empty and is NOT already a contactsfeature label is left
    alone (it would belong to another app).
  - Touches comments only; no data, policies, grants or other objects.
*/

DO $$
DECLARE
  r record;
  cur text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('cf_contacts', 'CRM contacts / leads (renamed from contacts)'),
    ('cf_deals', 'Sales deals pipeline (renamed from deals)'),
    ('cf_activities', 'Contact activity log (renamed from activities)'),
    ('cf_calendar_events', 'Calendar events / meetings (renamed from calendar_events)'),
    ('cf_tasks', 'CRM tasks (renamed from tasks)'),
    ('cf_notes', 'Contact notes (renamed from notes)'),
    ('cf_generated_images', 'AI generated images (renamed from generated_images)'),
    ('cf_voice_jobs', 'Voice agent jobs (renamed from voice_jobs)'),
    ('cf_ai_usage_logs', 'AI usage / token log per user (renamed from ai_usage_logs)'),
    ('video_jobs', 'Video agent jobs'),
    ('agent_metadata', 'AI agent metadata registry'),
    ('agent_metadata_backup_pre_gpt52', 'Backup of agent_metadata taken by the GPT-5.2 upgrade'),
    ('agent_runs', 'AI agent run history'),
    ('agent_logs', 'AI agent log entries'),
    ('agent_memory', 'AI agent memory store'),
    ('agent_threads', 'SDR agent conversation threads per contact'),
    ('autopilot_state', 'SDR autopilot state per contact'),
    ('autopilot_logs', 'SDR autopilot activity log'),
    ('adaptive_playbooks', 'Adaptive sales playbooks'),
    ('communication_optimizations', 'AI communication optimization results'),
    ('contact_agent_settings', 'Per-contact SDR agent settings'),
    ('contact_attachments', 'Contact attachments metadata'),
    ('contact_automations', 'Per-contact automations'),
    ('contact_files', 'Contact files (storage metadata)'),
    ('contact_insights', 'AI contact insights'),
    ('contact_journey_events', 'Contact journey timeline events'),
    ('contact_playbook_runs', 'Playbook runs per contact'),
    ('contact_timeline', 'Contact timeline entries'),
    ('crm_automated_workflows', 'Product intelligence automated CRM workflows'),
    ('crm_products', 'Product intelligence CRM products'),
    ('crm_sales_opportunities', 'Product intelligence CRM sales opportunities'),
    ('custom_field_definitions', 'Custom contact field definitions'),
    ('custom_field_values', 'Custom contact field values'),
    ('custom_prompts', 'GTM prompt hub custom prompts'),
    ('dashboard_widget_layouts', 'Dashboard widget layout preferences'),
    ('deal_health_analyses', 'AI deal health analyses'),
    ('discovery_questions', 'AI generated discovery questions'),
    ('email_analyses', 'AI email analyses'),
    ('email_compositions', 'AI email compositions'),
    ('email_templates', 'Email templates'),
    ('emails', 'Outbound / inbound emails queue and history'),
    ('kanban_column_configs', 'Kanban column configuration'),
    ('kanban_configs', 'Kanban board configuration'),
    ('lead_nurturing_strategies', 'AI lead nurturing strategies'),
    ('outbound_agents', 'Outbound agent personas'),
    ('playbooks', 'Sales playbooks'),
    ('product_ai_enrichments', 'AI product enrichments'),
    ('product_ai_suggestions', 'AI product suggestions'),
    ('product_contact_matches', 'Product to contact match scores'),
    ('product_drafts', 'Product outreach drafts'),
    ('prompt_generation_logs', 'GTM prompt generation log'),
    ('sales_forecasts', 'AI sales forecasts'),
    ('sdr_agent_performance', 'SDR agent performance metrics'),
    ('sdr_campaign_templates', 'SDR campaign templates'),
    ('sdr_campaigns', 'SDR campaigns'),
    ('sdr_user_preferences', 'SDR user preferences'),
    ('table_column_preferences', 'Table view column preferences'),
    ('timeline_view_preferences', 'Timeline view preferences'),
    ('tooltip_categories', 'UI tooltip categories'),
    ('tooltip_configurations', 'UI tooltip configurations'),
    ('user_ai_keys', 'BYOK per-user encrypted OpenAI key (service role only)'),
    ('user_ai_settings', 'Per-user AI model preferences'),
    ('user_email_keys', 'BYOK per-user encrypted email provider key (service role only)'),
    ('user_email_settings', 'Per-user email provider settings'),
    ('user_products', 'User products catalogue'),
    ('user_view_preferences', 'Per-user view preferences'),
    ('view_filters', 'Saved view filters'),
    ('view_preferences', 'View preferences'),
    ('view_presets', 'View presets')
  ) AS t(tbl, descr)
  LOOP
    IF to_regclass(format('public.%I', r.tbl)) IS NOT NULL THEN
      cur := obj_description(to_regclass(format('public.%I', r.tbl)), 'pg_class');
      IF cur IS NULL OR cur = '' OR cur LIKE '[app: contactsfeature]%' THEN
        EXECUTE format('COMMENT ON TABLE public.%I IS %L', r.tbl, '[app: contactsfeature] ' || r.descr);
      END IF;
    END IF;
  END LOOP;
END $$;
