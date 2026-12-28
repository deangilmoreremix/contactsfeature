-- [app: contactsfeature] SmartCRM migration: create agent metadata table. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
-- Create agent_metadata table
CREATE TABLE IF NOT EXISTS agent_metadata (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT UNIQUE NOT NULL,
    description TEXT,
    tools JSONB,
    input_schema JSONB,
    output_schema JSONB,
    recommended_ui_placement TEXT,
    trigger_options JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Enable Row Level Security
ALTER TABLE agent_metadata ENABLE ROW LEVEL SECURITY;

-- Create RLS policies for user access
-- Allow authenticated users to read agent metadata
DROP POLICY IF EXISTS "Allow authenticated users to read agent metadata" ON agent_metadata;
CREATE POLICY "Allow authenticated users to read agent metadata" ON agent_metadata
    FOR SELECT USING (auth.role() = 'authenticated');

-- Allow service role to manage agent metadata (insert, update, delete)
DROP POLICY IF EXISTS "Allow service role to manage agent metadata" ON agent_metadata;
CREATE POLICY "Allow service role to manage agent metadata" ON agent_metadata
    FOR ALL USING (auth.role() = 'service_role');