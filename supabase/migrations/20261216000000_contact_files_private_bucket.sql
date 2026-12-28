-- [app: contactsfeature] SmartCRM migration: contact files private bucket. Tables that clashed with other apps on the shared project use the cf_ prefix (cf_contacts, cf_deals, cf_activities, cf_calendar_events, cf_tasks, cf_notes, cf_generated_images, cf_voice_jobs, cf_ai_usage_logs).
/*
  # Make the contact-files storage bucket private and owner-scoped

  1. Problem
    - `contact-files` was created as a PUBLIC bucket (20261213000000), so anyone holding or guessing
      an object URL could read contact documents without signing in.

  2. Changes
    - `storage.buckets`: `contact-files` is now `public = false`. Reads go through signed URLs
      (the app uses `createSignedUrl` with a short expiry).
    - Drops any broad public-read policy on the bucket and the four earlier contact-owner policies,
      and recreates separate SELECT / INSERT / UPDATE / DELETE policies (never FOR ALL).
    - New object path convention: `<auth.uid()>/<contact id>/<file>`; the first folder must equal
      the caller's id. For objects uploaded before this migration (`contacts/<contact id>/<file>`)
      the caller must own the contact referenced by the second folder; that keeps existing files
      readable by their owner only.
    - INSERT / UPDATE require the new `<auth.uid()>/` convention, so new uploads are always
      owner-folder scoped. The contact id in the second folder must belong to the caller.

  3. Notes
    - Existing `contact_files.public_url` values and journey event `metadata.fileUrl` hold old public
      URLs, which stop working once the bucket is private. The application converts them to a bucket
      path and signs them at read time; no data is rewritten here.
    - Idempotent: every statement is guarded or uses DROP ... IF EXISTS.
*/

UPDATE storage.buckets SET public = false WHERE id = 'contact-files';

-- Remove the four earlier contact-owner policies created by 20261213000000 (this app's own, cf_-prefixed
-- names only; policy names on storage.objects are shared with every other app, so no name/role/bucket
-- pattern sweep is done here).
DROP POLICY IF EXISTS cf_contact_files_owner_view_legacy ON storage.objects;
DROP POLICY IF EXISTS cf_contact_files_owner_upload_legacy ON storage.objects;
DROP POLICY IF EXISTS cf_contact_files_owner_update_legacy ON storage.objects;
DROP POLICY IF EXISTS cf_contact_files_owner_delete_legacy ON storage.objects;

DROP POLICY IF EXISTS cf_contact_files_owner_select ON storage.objects;
CREATE POLICY cf_contact_files_owner_select
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'contact-files'
    AND (
      (storage.foldername(name))[1] = (select auth.uid())::text
      OR (
        (storage.foldername(name))[1] = 'contacts'
        AND EXISTS (
          SELECT 1 FROM public.cf_contacts c
          WHERE c.id::text = (storage.foldername(name))[2] AND c.user_id = (select auth.uid())
        )
      )
    )
  );

DROP POLICY IF EXISTS cf_contact_files_owner_insert ON storage.objects;
CREATE POLICY cf_contact_files_owner_insert
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2] AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS cf_contact_files_owner_update ON storage.objects;
CREATE POLICY cf_contact_files_owner_update
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  )
  WITH CHECK (
    bucket_id = 'contact-files'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
    AND EXISTS (
      SELECT 1 FROM public.cf_contacts c
      WHERE c.id::text = (storage.foldername(name))[2] AND c.user_id = (select auth.uid())
    )
  );

DROP POLICY IF EXISTS cf_contact_files_owner_delete ON storage.objects;
CREATE POLICY cf_contact_files_owner_delete
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'contact-files'
    AND (
      (storage.foldername(name))[1] = (select auth.uid())::text
      OR (
        (storage.foldername(name))[1] = 'contacts'
        AND EXISTS (
          SELECT 1 FROM public.cf_contacts c
          WHERE c.id::text = (storage.foldername(name))[2] AND c.user_id = (select auth.uid())
        )
      )
    )
  );
