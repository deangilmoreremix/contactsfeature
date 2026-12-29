--
-- SMARTCRM 2.0 — MASTER DATABASE SCHEMA
--
-- [app: contactsfeature] Reference copy. The shared Supabase project already has other apps' tables named
-- contacts / deals / activities / calendar_events / tasks / notes / voice_jobs / ai_usage_logs, so this
-- app's versions carry a cf_ prefix. The migrations in supabase/migrations are the source of truth.
--

----------------------------------------------------
-- EXTENSIONS
----------------------------------------------------

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";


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

CREATE INDEX IF NOT EXISTS contacts_email_idx ON cf_contacts(email);
CREATE INDEX IF NOT EXISTS contacts_status_idx ON cf_contacts(status);
CREATE INDEX IF NOT EXISTS contacts_autopilot_idx ON cf_contacts(autopilot_enabled);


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

CREATE INDEX IF NOT EXISTS deals_contact_idx ON cf_deals(contact_id);
CREATE INDEX IF NOT EXISTS deals_stage_idx ON cf_deals(stage);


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

CREATE INDEX IF NOT EXISTS calendar_events_contact_idx 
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

CREATE INDEX IF NOT EXISTS voice_jobs_status_idx ON cf_voice_jobs(status);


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

CREATE OR REPLACE FUNCTION update_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER contacts_update_timestamp
BEFORE UPDATE ON cf_contacts
FOR EACH ROW EXECUTE FUNCTION update_timestamp();

CREATE TRIGGER deals_update_timestamp
BEFORE UPDATE ON cf_deals
FOR EACH ROW EXECUTE FUNCTION update_timestamp();

CREATE TRIGGER voice_jobs_update_timestamp
BEFORE UPDATE ON cf_voice_jobs
FOR EACH ROW EXECUTE FUNCTION update_timestamp();

CREATE TRIGGER video_jobs_update_timestamp
BEFORE UPDATE ON video_jobs
FOR EACH ROW EXECUTE FUNCTION update_timestamp();


----------------------------------------------------
-- RPC FUNCTIONS
----------------------------------------------------

--
-- Save agent activity
--
CREATE OR REPLACE FUNCTION save_activity(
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
CREATE OR REPLACE FUNCTION update_contact_status(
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
CREATE OR REPLACE FUNCTION write_score(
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
CREATE OR REPLACE FUNCTION rpc_compute_deal_risk(did uuid)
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

CREATE POLICY "service_role_all" ON cf_contacts
  FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "service_role_all" ON cf_deals
  FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "service_role_all" ON agent_memory
  FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "service_role_all" ON cf_calendar_events
  FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "service_role_all" ON cf_voice_jobs
  FOR ALL USING (auth.role() = 'service_role');

CREATE POLICY "service_role_all" ON video_jobs
  FOR ALL USING (auth.role() = 'service_role');
