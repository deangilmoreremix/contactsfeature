/*
  # Calendar AI backend: ownership, timezone and overlap protection

  Backs netlify/functions/calendar-list.js and calendar-schedule.js. The skills-api and
  playbooks-ai functions need no schema change (playbooks are saved to the existing
  `adaptive_playbooks` table, which already has owner-only RLS; the legacy `playbooks`
  table has no user_id and is intentionally not used).

  1. Changes to `calendar_events`
    - `user_id` (uuid, references auth.users) - owner of the event; backfilled from contacts.user_id
    - `timezone` (text) - IANA zone the user booked in (timestamps stay UTC timestamptz)
    - exclusion constraint `calendar_events_no_overlap`: a user cannot have two non-cancelled
      events with overlapping [start_time, end_time). Race-proof backstop for the application check.
      Skipped with a NOTICE if existing data already overlaps (clean up, then re-run the block).
      Only exclusion_violation / check_violation / invalid_object_definition are swallowed; any other
      error (lock timeout, permissions...) aborts the migration. Rows with end_time < start_time are
      excluded from the constraint predicate (tstzrange would raise on them).
    - `user_id` defaults to auth.uid() and becomes NOT NULL after backfill, but only if no NULL rows
      remain (otherwise a NOTICE is raised and the column stays nullable; INSERT policies still
      require user_id = auth.uid() so no new NULL-owner rows can be created by users).

  2. Security
    - RLS stays enabled on `calendar_events`
    - The permissive "Authenticated users can access calendar events" (USING true) policy is replaced by
      separate SELECT / INSERT / UPDATE / DELETE policies scoped to the owner
      (user_id = auth.uid() OR the event's contact belongs to auth.uid()).
      INSERT and UPDATE WITH CHECK both require user_id = auth.uid() AND (contact_id IS NULL OR the
      contact belongs to auth.uid()), so a user cannot re-home an event onto someone else's contact
      or leave it without an owner.

  3. Indexes
    - (user_id, start_time) for range listing
*/

SET LOCAL lock_timeout = '5s';

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS timezone text;

UPDATE calendar_events ce
SET user_id = c.user_id
FROM contacts c
WHERE ce.contact_id = c.id AND ce.user_id IS NULL AND c.user_id IS NOT NULL;

ALTER TABLE calendar_events ALTER COLUMN user_id SET DEFAULT auth.uid();

CREATE INDEX IF NOT EXISTS calendar_events_user_start_idx ON calendar_events(user_id, start_time);

-- Make user_id NOT NULL only when the backfill left no orphan rows.
DO $$
DECLARE
  null_rows bigint;
BEGIN
  SELECT count(*) INTO null_rows FROM calendar_events WHERE user_id IS NULL;
  IF null_rows = 0 THEN
    ALTER TABLE calendar_events ALTER COLUMN user_id SET NOT NULL;
  ELSE
    RAISE NOTICE 'calendar_events.user_id left nullable: % row(s) have no owner (assign or delete them, then SET NOT NULL)', null_rows;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_no_overlap') THEN
    ALTER TABLE calendar_events
      ADD CONSTRAINT calendar_events_no_overlap
      EXCLUDE USING gist (
        user_id WITH =,
        tstzrange(start_time, end_time) WITH &&
      ) WHERE (user_id IS NOT NULL AND start_time IS NOT NULL AND end_time IS NOT NULL
               AND end_time >= start_time AND status IS DISTINCT FROM 'cancelled');
  END IF;
EXCEPTION
  WHEN exclusion_violation OR check_violation OR invalid_object_definition THEN
    RAISE NOTICE 'calendar_events_no_overlap not added: %', SQLERRM;
END $$;

ALTER TABLE calendar_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated users can access calendar events" ON calendar_events;
DROP POLICY IF EXISTS "Users can view calendar events" ON calendar_events;
DROP POLICY IF EXISTS "Users can manage calendar events" ON calendar_events;

DROP POLICY IF EXISTS "calendar_events_select_own" ON calendar_events;
CREATE POLICY "calendar_events_select_own" ON calendar_events
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR contact_id IN (SELECT id FROM contacts WHERE user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "calendar_events_insert_own" ON calendar_events;
CREATE POLICY "calendar_events_insert_own" ON calendar_events
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND (contact_id IS NULL OR contact_id IN (SELECT id FROM contacts WHERE user_id = (SELECT auth.uid())))
  );

DROP POLICY IF EXISTS "calendar_events_update_own" ON calendar_events;
CREATE POLICY "calendar_events_update_own" ON calendar_events
  FOR UPDATE TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR contact_id IN (SELECT id FROM contacts WHERE user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND (contact_id IS NULL OR contact_id IN (SELECT id FROM contacts WHERE user_id = (SELECT auth.uid())))
  );

DROP POLICY IF EXISTS "calendar_events_delete_own" ON calendar_events;
CREATE POLICY "calendar_events_delete_own" ON calendar_events
  FOR DELETE TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR contact_id IN (SELECT id FROM contacts WHERE user_id = (SELECT auth.uid()))
  );
