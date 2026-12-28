/*
  # [app: contactsfeature] Grant table privileges to `authenticated`

  1. Why
     - On the shared project, new tables in `public` are not granted to `authenticated` by default, so
       every signed-in request failed with "permission denied for table cf_contacts" before any RLS
       policy ran (found by testing against the live project as a signed-in user).
  2. Changes
     - Grants SELECT, INSERT, UPDATE, DELETE on every table labelled `[app: contactsfeature]` to
       `authenticated`, plus USAGE/SELECT on the sequences those tables own.
     - NOT granted: user_ai_keys and user_email_keys (ciphertext, service role only), TRUNCATE,
       REFERENCES and TRIGGER.
  3. Security
     - Every one of these tables has RLS enabled; the existing owner policies still decide which rows
       a user can see or change. `anon` is unchanged.
*/

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND obj_description(c.oid, 'pg_class') LIKE '[app: contactsfeature]%'
      AND c.relname NOT IN ('user_ai_keys', 'user_email_keys')
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', r.relname);
  END LOOP;

  FOR r IN
    SELECT s.relname
    FROM pg_class s
    JOIN pg_namespace sn ON sn.oid = s.relnamespace
    JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
    JOIN pg_class t ON t.oid = d.refobjid
    WHERE s.relkind = 'S'
      AND sn.nspname = 'public'
      AND obj_description(t.oid, 'pg_class') LIKE '[app: contactsfeature]%'
      AND t.relname NOT IN ('user_ai_keys', 'user_email_keys')
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO authenticated', r.relname);
  END LOOP;
END $$;
