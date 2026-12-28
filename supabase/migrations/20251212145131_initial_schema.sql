-- [app: contactsfeature] SmartCRM migration: initial schema. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
--
-- SMARTCRM 2.0 — MASTER DATABASE SCHEMA
--

----------------------------------------------------
-- EXTENSIONS
----------------------------------------------------

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA extensions;


----------------------------------------------------
-- CONTACTS TABLE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS cf_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  email text UNIQUE,
  phone text,
  company text,
  status text DEFAULT 'new',
  lead_score int DEFAULT 0,
  persona text,
  autopilot_enabled boolean DEFAULT false,
  autopilot_state text DEFAULT 'new',
  last_message text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- 002_create_contacts_table.sql may already have created cf_contacts with a different column set:
-- make sure every column used below exists before indexing it.
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS company text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS status text DEFAULT 'new';
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS lead_score int DEFAULT 0;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS persona text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS autopilot_enabled boolean DEFAULT false;
-- (20260302044103 renames this column to pipeline_stage; do not re-add it on a replay)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cf_contacts' AND column_name = 'pipeline_stage') THEN
    ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS autopilot_state text DEFAULT 'new';
  END IF;
END $$;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS last_message text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

CREATE INDEX IF NOT EXISTS cf_contacts_email_idx ON cf_contacts(email);
CREATE INDEX IF NOT EXISTS cf_contacts_status_idx ON cf_contacts(status);
CREATE INDEX IF NOT EXISTS cf_contacts_autopilot_idx ON cf_contacts(autopilot_enabled);


----------------------------------------------------
-- DEALS TABLE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS cf_deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  stage text DEFAULT 'lead',
  value numeric DEFAULT 0,
  risk_score int DEFAULT 0,
  objection_level int DEFAULT 0,
  stage_stagnation int DEFAULT 0,
  days_since_reply int DEFAULT 0,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cf_deals_contact_idx ON cf_deals(contact_id);
CREATE INDEX IF NOT EXISTS cf_deals_stage_idx ON cf_deals(stage);


----------------------------------------------------
-- AGENT MEMORY TABLE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS agent_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  memory_type text CHECK (memory_type IN ('short', 'mid', 'long')),
  data jsonb,
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS agent_memory_contact_idx 
  ON agent_memory(contact_id);

CREATE INDEX IF NOT EXISTS agent_memory_type_idx 
  ON agent_memory(memory_type);


----------------------------------------------------
-- CALENDAR EVENTS
----------------------------------------------------

CREATE TABLE IF NOT EXISTS cf_calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  scheduled_for timestamptz NOT NULL,
  status text DEFAULT 'scheduled',
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cf_calendar_events_contact_idx 
  ON cf_calendar_events(contact_id);


----------------------------------------------------
-- VOICE JOB QUEUE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS cf_voice_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  script text,
  audio_base64 text,
  status text DEFAULT 'pending',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cf_voice_jobs_status_idx ON cf_voice_jobs(status);


----------------------------------------------------
-- VIDEO JOB QUEUE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS video_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  template text,
  props jsonb,
  video_base64 text,
  status text DEFAULT 'pending',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS video_jobs_status_idx ON video_jobs(status);


----------------------------------------------------
-- PLAYBOOKS TABLE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS playbooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text,
  data jsonb,
  created_at timestamptz DEFAULT now()
);


----------------------------------------------------
-- AUTOPILOT LOG TABLE
----------------------------------------------------

CREATE TABLE IF NOT EXISTS autopilot_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  state text,
  event text,
  details jsonb,
  created_at timestamptz DEFAULT now()
);


----------------------------------------------------
-- TRIGGERS
----------------------------------------------------

CREATE OR REPLACE FUNCTION cf_update_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cf_contacts_update_timestamp ON cf_contacts;
CREATE TRIGGER cf_contacts_update_timestamp
BEFORE UPDATE ON cf_contacts
FOR EACH ROW EXECUTE FUNCTION cf_update_timestamp();

DROP TRIGGER IF EXISTS cf_deals_update_timestamp ON cf_deals;
CREATE TRIGGER cf_deals_update_timestamp
BEFORE UPDATE ON cf_deals
FOR EACH ROW EXECUTE FUNCTION cf_update_timestamp();

DROP TRIGGER IF EXISTS cf_voice_jobs_update_timestamp ON cf_voice_jobs;
CREATE TRIGGER cf_voice_jobs_update_timestamp
BEFORE UPDATE ON cf_voice_jobs
FOR EACH ROW EXECUTE FUNCTION cf_update_timestamp();

DROP TRIGGER IF EXISTS video_jobs_update_timestamp ON video_jobs;
CREATE TRIGGER video_jobs_update_timestamp
BEFORE UPDATE ON video_jobs
FOR EACH ROW EXECUTE FUNCTION cf_update_timestamp();


----------------------------------------------------
-- RPC FUNCTIONS
----------------------------------------------------

--
-- Save agent activity
--
CREATE OR REPLACE FUNCTION cf_save_activity(
  contact_id uuid,
  activity jsonb
)
RETURNS void AS $$
BEGIN
  INSERT INTO autopilot_logs(contact_id, state, event, details)
  VALUES (contact_id, 'activity', 'saved', activity);
END;
$$ LANGUAGE plpgsql;


--
-- Update contact status
--
CREATE OR REPLACE FUNCTION cf_update_contact_status(
  cid uuid,
  new_status text
)
RETURNS void AS $$
BEGIN
  UPDATE cf_contacts
  SET status = new_status
  WHERE id = cid;
END;
$$ LANGUAGE plpgsql;


--
-- Write score
--
CREATE OR REPLACE FUNCTION cf_write_score(
  cid uuid,
  score int
)
RETURNS void AS $$
BEGIN
  UPDATE cf_contacts
  SET lead_score = score
  WHERE id = cid;
END;
$$ LANGUAGE plpgsql;


--
-- Compute Deal Risk wrapper
--
CREATE OR REPLACE FUNCTION cf_rpc_compute_deal_risk(did uuid)
RETURNS jsonb AS $$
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
$$ LANGUAGE plpgsql;


----------------------------------------------------
-- ROW LEVEL SECURITY
----------------------------------------------------

ALTER TABLE cf_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cf_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE cf_calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cf_voice_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE video_jobs ENABLE ROW LEVEL SECURITY;


----------------------------------------------------
-- POLICIES
----------------------------------------------------

DROP POLICY IF EXISTS "service_role_all" ON cf_contacts;
CREATE POLICY "service_role_all" ON cf_contacts
  FOR ALL USING (auth.role() = 'service_role');

DROP POLICY IF EXISTS "service_role_all" ON cf_deals;
CREATE POLICY "service_role_all" ON cf_deals
  FOR ALL USING (auth.role() = 'service_role');

DROP POLICY IF EXISTS "service_role_all" ON agent_memory;
CREATE POLICY "service_role_all" ON agent_memory
  FOR ALL USING (auth.role() = 'service_role');

DROP POLICY IF EXISTS "service_role_all" ON cf_calendar_events;
CREATE POLICY "service_role_all" ON cf_calendar_events
  FOR ALL USING (auth.role() = 'service_role');

DROP POLICY IF EXISTS "service_role_all" ON cf_voice_jobs;
CREATE POLICY "service_role_all" ON cf_voice_jobs
  FOR ALL USING (auth.role() = 'service_role');

DROP POLICY IF EXISTS "service_role_all" ON video_jobs;
CREATE POLICY "service_role_all" ON video_jobs
  FOR ALL USING (auth.role() = 'service_role');
