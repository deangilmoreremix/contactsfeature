-- [app: contactsfeature] SmartCRM migration: fix function search paths. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Fix Function Search Paths

  This migration fixes function search paths to prevent SQL injection vulnerabilities.
  All functions are updated with SET search_path = public for security.

  ## Functions Updated
  - cf_rpc_compute_deal_risk
  - cf_write_score
  - cf_update_view_preferences_updated_at
  - cf_update_updated_at_column
  - cf_update_tooltip_updated_at
  - cf_update_timestamp
  - cf_save_activity
  - cf_update_contact_status
*/

-- Fix cf_rpc_compute_deal_risk function
CREATE OR REPLACE FUNCTION public.cf_rpc_compute_deal_risk(did uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result jsonb;
BEGIN
  SELECT json_build_object(
    'risk_score', risk_score,
    'updated_at', now()
  )
  INTO result
  FROM cf_deals
  WHERE id = did;
  
  RETURN result;
END;
$$;

-- Fix cf_write_score function
CREATE OR REPLACE FUNCTION public.cf_write_score(cid uuid, score integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE cf_contacts
  SET lead_score = score
  WHERE id = cid;
END;
$$;

-- Fix cf_update_view_preferences_updated_at function
CREATE OR REPLACE FUNCTION public.cf_update_view_preferences_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- Fix cf_update_updated_at_column function
CREATE OR REPLACE FUNCTION public.cf_update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.updatedAt = NOW();
  RETURN NEW;
END;
$$;

-- Fix cf_update_tooltip_updated_at function
CREATE OR REPLACE FUNCTION public.cf_update_tooltip_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Fix cf_update_timestamp function
CREATE OR REPLACE FUNCTION public.cf_update_timestamp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Fix cf_save_activity function
CREATE OR REPLACE FUNCTION public.cf_save_activity(contact_id uuid, activity jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO autopilot_logs(contact_id, state, event, details)
  VALUES (contact_id, 'activity', 'saved', activity);
END;
$$;

-- Fix cf_update_contact_status function
CREATE OR REPLACE FUNCTION public.cf_update_contact_status(cid uuid, new_status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE cf_contacts
  SET status = new_status
  WHERE id = cid;
END;
$$;
