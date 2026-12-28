-- [app: contactsfeature] SmartCRM migration: create crm setup rpc. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Atomic CRM setup (product + opportunity + workflow)

  1. New function
    - `public.cf_create_crm_setup(p_product jsonb, p_opportunity jsonb, p_workflow jsonb) RETURNS jsonb`
      inserts one `crm_products` row, one `crm_sales_opportunities` row (linked to the new product)
      and one `crm_automated_workflows` row (linked to the new opportunity) in a single statement
      transaction. If any insert fails, nothing is kept (no half-created CRM setup).

  2. Security
    - SECURITY INVOKER, so the caller's RLS policies on the three tables apply; `user_id` comes from
      the column default `auth.uid()`, never from the payload.
    - EXECUTE is revoked from PUBLIC / anon and granted to `authenticated` only.
    - Input shape and limits are validated by the `crm-integration` Netlify function before the call.
*/

CREATE OR REPLACE FUNCTION public.cf_create_crm_setup(
  p_product jsonb,
  p_opportunity jsonb,
  p_workflow jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_product public.crm_products;
  v_opp public.crm_sales_opportunities;
  v_wf public.crm_automated_workflows;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '28000';
  END IF;

  INSERT INTO public.crm_products (name, category, description, pricing, features, target_market, competitors, analysis_id)
  VALUES (
    p_product->>'name',
    p_product->>'category',
    p_product->>'description',
    CASE WHEN jsonb_typeof(p_product->'pricing') = 'object' THEN p_product->'pricing' ELSE NULL END,
    coalesce(p_product->'features', '[]'::jsonb),
    p_product->>'target_market',
    coalesce(p_product->'competitors', '[]'::jsonb),
    nullif(p_product->>'analysis_id', '')
  )
  RETURNING * INTO v_product;

  INSERT INTO public.crm_sales_opportunities (product_id, contact_ids, value, probability, stage, expected_close_date, generated_content, analysis_id)
  VALUES (
    v_product.id,
    coalesce(p_opportunity->'contact_ids', '[]'::jsonb),
    (p_opportunity->>'value')::numeric,
    (p_opportunity->>'probability')::numeric,
    p_opportunity->>'stage',
    nullif(p_opportunity->>'expected_close_date', '')::timestamptz,
    CASE WHEN jsonb_typeof(p_opportunity->'generated_content') = 'object' THEN p_opportunity->'generated_content' ELSE NULL END,
    nullif(p_opportunity->>'analysis_id', '')
  )
  RETURNING * INTO v_opp;

  INSERT INTO public.crm_automated_workflows (opportunity_id, status, steps, current_step)
  VALUES (
    v_opp.id,
    coalesce(p_workflow->>'status', 'pending'),
    coalesce(p_workflow->'steps', '[]'::jsonb),
    coalesce((p_workflow->>'current_step')::integer, 0)
  )
  RETURNING * INTO v_wf;

  RETURN jsonb_build_object('product', to_jsonb(v_product), 'opportunity', to_jsonb(v_opp), 'workflow', to_jsonb(v_wf));
END;
$$;

REVOKE ALL ON FUNCTION public.cf_create_crm_setup(jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cf_create_crm_setup(jsonb, jsonb, jsonb) TO authenticated;
