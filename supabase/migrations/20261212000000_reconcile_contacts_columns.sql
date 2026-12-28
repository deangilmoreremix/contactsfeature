-- [app: contactsfeature] SmartCRM migration: reconcile contacts columns. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Reconcile `contacts` columns and add `activities`

  ## Why
  `contacts` is defined by two migrations that disagree:
  - `002_create_contacts_table.sql` uses UNQUOTED camelCase identifiers (firstName, aiScore...).
    Postgres folds those to lowercase, so the columns are really `firstname`, `aiscore`, ...
    and the app's camelCase JSON keys never match them.
  - `20251212145131_initial_schema.sql` uses snake_case (`lead_score`, `created_at`) and has no
    first/last name, title, tags etc.
  Both use `CREATE TABLE IF NOT EXISTS`, so whichever ran first decides what exists. Server code
  reads a mix of all three spellings.

  ## What this migration does (additive only)
  1. Adds the snake_case columns the app model needs, each with `IF NOT EXISTS`.
  2. Backfills them from the legacy lowercase columns (`firstname`, `aiscore`, ...) and from
     `lead_score` when those exist. Nothing is dropped or renamed, so legacy readers keep working.
  3. Creates `activities` (read by the SDR and insights functions but never created before)
     with RLS and one policy per operation.

  The app maps rows with `src/utils/contactMapper.ts`, which reads snake_case first and falls
  back to the legacy spellings.

  ## Not applied automatically
  Review before running it on any shared database. Existing RLS policies on `contacts` are not
  touched here.
*/

-- 1. Canonical snake_case columns -------------------------------------------------------------
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS first_name text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS last_name text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS company text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS industry text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS avatar_src text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS sources text[];
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS interest_level text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS status text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS last_connected text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS ai_score integer;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS tags text[];
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS is_favorite boolean;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS social_profiles jsonb;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS custom_fields jsonb;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS is_mock_data boolean;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS is_example boolean;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS data_source text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS mock_data_type text;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE cf_contacts ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cf_contacts_ai_score_range' AND conrelid = 'public.cf_contacts'::regclass) THEN
    ALTER TABLE cf_contacts
      ADD CONSTRAINT cf_contacts_ai_score_range CHECK (ai_score IS NULL OR (ai_score >= 0 AND ai_score <= 100));
  END IF;
END $$;

-- 2. Backfill from legacy spellings (only where the legacy column exists) -----------------------
DO $$
DECLARE
  pair text[];
  pairs text[][] := ARRAY[
    ARRAY['firstname',     'first_name'],
    ARRAY['lastname',      'last_name'],
    ARRAY['avatarsrc',     'avatar_src'],
    ARRAY['interestlevel', 'interest_level'],
    ARRAY['lastconnected', 'last_connected'],
    ARRAY['aiscore',       'ai_score'],
    ARRAY['isfavorite',    'is_favorite'],
    ARRAY['socialprofiles','social_profiles'],
    ARRAY['customfields',  'custom_fields'],
    ARRAY['ismockdata',    'is_mock_data'],
    ARRAY['isexample',     'is_example'],
    ARRAY['datasource',    'data_source'],
    ARRAY['createdby',     'created_by'],
    ARRAY['mockdatatype',  'mock_data_type'],
    ARRAY['createdat',     'created_at'],
    ARRAY['updatedat',     'updated_at'],
    ARRAY['lead_score',    'ai_score']
  ];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY pairs LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'cf_contacts' AND column_name = pair[1]
    ) THEN
      -- Only fill gaps; never overwrite a value already stored in the canonical column.
      EXECUTE format(
        'UPDATE public.cf_contacts SET %I = %I WHERE %I IS NULL AND %I IS NOT NULL',
        pair[2], pair[1], pair[2], pair[1]
      );
    END IF;
  END LOOP;
END $$;

-- Legacy lowercase columns were NOT NULL. New rows are written to the snake_case columns, so relax
-- the legacy constraints (relaxing only; no data changes).
DO $$
DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['firstname','lastname','name','email','title','company','interestlevel','status'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'cf_contacts' AND column_name = c) THEN
      EXECUTE format('ALTER TABLE public.cf_contacts ALTER COLUMN %I DROP NOT NULL', c);
    END IF;
  END LOOP;
END $$;

-- Defaults are applied AFTER the backfill so a default value can never mask legacy data.
DO $$
DECLARE
  d text[];
  defs text[][] := ARRAY[
    ARRAY['sources',        '''{}''::text[]'],
    ARRAY['interest_level', '''medium'''],
    ARRAY['is_favorite',    'false'],
    ARRAY['social_profiles','''{}''::jsonb'],
    ARRAY['custom_fields',  '''{}''::jsonb'],
    ARRAY['is_mock_data',   'false'],
    ARRAY['is_example',     'false'],
    ARRAY['data_source',    '''manual'''],
    ARRAY['created_by',     '''user'''],
    ARRAY['created_at',     'now()'],
    ARRAY['updated_at',     'now()']
  ];
BEGIN
  FOREACH d SLICE 1 IN ARRAY defs LOOP
    EXECUTE format('UPDATE public.cf_contacts SET %I = %s WHERE %I IS NULL', d[1], d[2], d[1]);
    EXECUTE format('ALTER TABLE public.cf_contacts ALTER COLUMN %I SET DEFAULT %s', d[1], d[2]);
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_cf_contacts_ai_score ON cf_contacts(ai_score DESC);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_interest_level ON cf_contacts(interest_level);
CREATE INDEX IF NOT EXISTS idx_cf_contacts_user_id ON cf_contacts(user_id);

-- 3. activities -------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cf_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid REFERENCES cf_contacts(id) ON DELETE CASCADE,
  deal_id uuid,
  type text NOT NULL DEFAULT 'note',
  description text,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cf_activities_contact_created ON cf_activities(contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cf_activities_user_id ON cf_activities(user_id);

ALTER TABLE cf_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their activities" ON cf_activities;
CREATE POLICY "Users can view their activities" ON cf_activities
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM cf_contacts c WHERE c.id = cf_activities.contact_id AND c.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Users can create their activities" ON cf_activities;
CREATE POLICY "Users can create their activities" ON cf_activities
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can update their activities" ON cf_activities;
CREATE POLICY "Users can update their activities" ON cf_activities
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Users can delete their activities" ON cf_activities;
CREATE POLICY "Users can delete their activities" ON cf_activities
  FOR DELETE TO authenticated
  USING (user_id = auth.uid());
