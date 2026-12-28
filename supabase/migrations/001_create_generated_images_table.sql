-- [app: contactsfeature] SmartCRM migration: create generated images table. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
-- Create generated_images table for storing AI-generated images
CREATE TABLE IF NOT EXISTS cf_generated_images (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  url TEXT NOT NULL,
  thumbnail_url TEXT,
  file_size BIGINT NOT NULL,
  mime_type TEXT NOT NULL,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Create indexes for better performance
CREATE INDEX IF NOT EXISTS idx_cf_generated_images_user_id ON cf_generated_images(user_id);
CREATE INDEX IF NOT EXISTS idx_cf_generated_images_created_at ON cf_generated_images(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cf_generated_images_metadata ON cf_generated_images USING gin(metadata);

-- Enable Row Level Security
ALTER TABLE cf_generated_images ENABLE ROW LEVEL SECURITY;

-- Create policy for users to only access their own images
DROP POLICY IF EXISTS "Users can only access their own generated images" ON cf_generated_images;
CREATE POLICY "Users can only access their own generated images"
  ON cf_generated_images
  FOR ALL
  USING (auth.uid() = user_id);

-- Create storage buckets for images and thumbnails
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('cf-generated-images', 'cf-generated-images', true, 10485760, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp']),
  ('cf-generated-thumbnails', 'cf-generated-thumbnails', true, 1048576, ARRAY['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- Create storage policies for the buckets
DROP POLICY IF EXISTS cf_generated_images_insert_own ON storage.objects;
CREATE POLICY cf_generated_images_insert_own
  ON storage.objects
  FOR INSERT
  WITH CHECK (bucket_id = 'cf-generated-images' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS cf_generated_images_select_own ON storage.objects;
CREATE POLICY cf_generated_images_select_own
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'cf-generated-images' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS cf_generated_images_update_own ON storage.objects;
CREATE POLICY cf_generated_images_update_own
  ON storage.objects
  FOR UPDATE
  USING (bucket_id = 'cf-generated-images' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS cf_generated_images_delete_own ON storage.objects;
CREATE POLICY cf_generated_images_delete_own
  ON storage.objects
  FOR DELETE
  USING (bucket_id = 'cf-generated-images' AND auth.uid()::text = (storage.foldername(name))[1]);

-- Same policies for thumbnails
DROP POLICY IF EXISTS cf_generated_thumbnails_insert_own ON storage.objects;
CREATE POLICY cf_generated_thumbnails_insert_own
  ON storage.objects
  FOR INSERT
  WITH CHECK (bucket_id = 'cf-generated-thumbnails' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS cf_generated_thumbnails_select_own ON storage.objects;
CREATE POLICY cf_generated_thumbnails_select_own
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'cf-generated-thumbnails' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS cf_generated_thumbnails_update_own ON storage.objects;
CREATE POLICY cf_generated_thumbnails_update_own
  ON storage.objects
  FOR UPDATE
  USING (bucket_id = 'cf-generated-thumbnails' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS cf_generated_thumbnails_delete_own ON storage.objects;
CREATE POLICY cf_generated_thumbnails_delete_own
  ON storage.objects
  FOR DELETE
  USING (bucket_id = 'cf-generated-thumbnails' AND auth.uid()::text = (storage.foldername(name))[1]);

-- Create function to update updated_at timestamp
CREATE OR REPLACE FUNCTION cf_update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

-- Create trigger to automatically update updated_at
DROP TRIGGER IF EXISTS update_generated_images_updated_at ON cf_generated_images;
CREATE TRIGGER update_generated_images_updated_at
  BEFORE UPDATE ON cf_generated_images
  FOR EACH ROW
  EXECUTE FUNCTION cf_update_updated_at_column();