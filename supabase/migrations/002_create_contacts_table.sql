-- [app: contactsfeature] SmartCRM migration: create contacts table. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
-- Create contacts table for storing contact information
CREATE TABLE IF NOT EXISTS cf_contacts (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  firstName TEXT NOT NULL,
  lastName TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  industry TEXT,
  avatarSrc TEXT,
  sources TEXT[] DEFAULT '{}',
  interestLevel TEXT NOT NULL DEFAULT 'medium' CHECK (interestLevel IN ('hot', 'medium', 'low', 'cold')),
  status TEXT NOT NULL DEFAULT 'lead' CHECK (status IN ('active', 'pending', 'inactive', 'lead', 'prospect', 'customer', 'churned')),
  lastConnected TEXT,
  notes TEXT,
  aiScore INTEGER CHECK (aiScore >= 0 AND aiScore <= 100),
  tags TEXT[],
  isFavorite BOOLEAN DEFAULT false,
  socialProfiles JSONB DEFAULT '{}',
  customFields JSONB DEFAULT '{}',
  createdAt TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updatedAt TIMESTAMP WITH TIME ZONE DEFAULT NOW(),

  -- NEW: Mock data classification fields
  isMockData BOOLEAN DEFAULT false,
  isExample BOOLEAN DEFAULT false,
  dataSource TEXT DEFAULT 'manual' CHECK (dataSource IN ('mock', 'real', 'imported', 'manual')),
  createdBy TEXT DEFAULT 'user' CHECK (createdBy IN ('system', 'user', 'demo')),
  mockDataType TEXT CHECK (mockDataType IN ('sample', 'demo', 'test'))
);

-- Create indexes for better performance
CREATE INDEX IF NOT EXISTS idx_cf_contacts_email ON cf_contacts(email);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_company ON cf_contacts(company);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_interestLevel ON cf_contacts(interestLevel);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_status ON cf_contacts(status);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_aiScore ON cf_contacts(aiScore DESC);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_createdAt ON cf_contacts(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_updatedAt ON cf_contacts(updatedAt DESC);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_isFavorite ON cf_contacts(isFavorite);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_industry ON cf_contacts(industry);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_sources ON cf_contacts USING gin(sources);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_tags ON cf_contacts USING gin(tags);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_socialProfiles ON cf_contacts USING gin(socialProfiles);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_customFields ON cf_contacts USING gin(customFields);

-- Enable Row Level Security
ALTER TABLE cf_contacts ENABLE ROW LEVEL SECURITY;

-- Create policy for users to access their own contacts (assuming user_id will be added later if needed)
-- For now, allow all operations since this is a single-user setup
DROP POLICY IF EXISTS "Allow all operations on contacts" ON cf_contacts;
CREATE POLICY "Allow all operations on contacts"
  ON cf_contacts
  FOR ALL
  USING (true);

-- Create function to update updated_at timestamp
CREATE OR REPLACE FUNCTION cf_update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updatedAt = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

-- Create trigger to automatically update updated_at
DROP TRIGGER IF EXISTS update_contacts_updated_at ON cf_contacts;
CREATE TRIGGER update_contacts_updated_at
  BEFORE UPDATE ON cf_contacts
  FOR EACH ROW
  EXECUTE FUNCTION cf_update_updated_at_column();