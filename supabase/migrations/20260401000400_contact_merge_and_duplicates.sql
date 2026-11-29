/*
  # Contact duplicate detection and merge

  ## find_contact_duplicates(p_contact_ids uuid[] DEFAULT NULL)
  Returns groups of the caller's contacts that share a normalized email, a normalized phone
  (last 10 digits, min 7 digits) or the same name + company. Runs as the caller (SECURITY
  INVOKER) so RLS limits it to their own contacts. When p_contact_ids is given, only groups
  that contain one of those contacts are returned.

  ## merge_contacts(p_winner, p_losers, p_overrides, p_dry_run)
  Merges 2-9 contacts into the winner, as the caller (RLS applies; every id must be visible):
  - empty winner fields are filled from the first loser that has a value
  - tags / sources are unioned; socialprofiles / customfields are merged (winner wins);
    notes are concatenated; isfavorite is OR-ed
  - p_overrides {"field": "<record id>"} forces a field's value from a specific record
  - related rows (timeline, attachments, custom field values, enrichments, deals, ...) are
    re-pointed to the winner; rows that would violate a uniqueness rule are dropped
  - the losers are deleted, the winner updated, and a 'merged' timeline entry records the
    merged ids and snapshots of the removed contacts (so nothing is silently lost)
  - p_dry_run = true returns the merged record without writing anything
  Works against either contacts column naming (camelCase/lowercase or snake_case) because it
  reads rows through to_jsonb().
*/

CREATE OR REPLACE FUNCTION public._merge_jsonb_empty(v jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT v IS NULL
      OR v = 'null'::jsonb
      OR v = '""'::jsonb
      OR v = '[]'::jsonb
      OR v = '{}'::jsonb
$$;

CREATE OR REPLACE FUNCTION public.find_contact_duplicates(p_contact_ids uuid[] DEFAULT NULL)
RETURNS TABLE (reason text, match_key text, contact_ids uuid[])
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH base AS (
    SELECT c.id, to_jsonb(c) AS j FROM contacts c
  ),
  keys AS (
    SELECT id, 'email'::text AS kind, lower(btrim(j->>'email')) AS k
      FROM base WHERE nullif(btrim(coalesce(j->>'email', '')), '') IS NOT NULL
    UNION ALL
    SELECT id, 'phone', right(regexp_replace(coalesce(j->>'phone', ''), '\D', '', 'g'), 10)
      FROM base WHERE length(regexp_replace(coalesce(j->>'phone', ''), '\D', '', 'g')) >= 7
    UNION ALL
    SELECT id, 'name_company',
           lower(btrim(coalesce(nullif(btrim(coalesce(j->>'name', '')), ''),
                                btrim(coalesce(j->>'firstname', j->>'first_name', '') || ' ' ||
                                      coalesce(j->>'lastname', j->>'last_name', '')))))
           || '|' || lower(btrim(coalesce(j->>'company', '')))
      FROM base
     WHERE nullif(btrim(coalesce(j->>'company', '')), '') IS NOT NULL
       AND (nullif(btrim(coalesce(j->>'name', '')), '') IS NOT NULL
            OR nullif(btrim(coalesce(j->>'firstname', j->>'first_name', '')), '') IS NOT NULL)
  )
  SELECT kind, k, array_agg(DISTINCT id)
    FROM keys
   GROUP BY kind, k
  HAVING count(DISTINCT id) > 1
     AND (p_contact_ids IS NULL OR array_agg(DISTINCT id) && p_contact_ids)
$$;

CREATE OR REPLACE FUNCTION public.merge_contacts(
  p_winner uuid,
  p_losers uuid[],
  p_overrides jsonb DEFAULT '{}'::jsonb,
  p_dry_run boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_skip constant text[] := ARRAY['id', 'createdat', 'created_at', 'updatedat', 'updated_at', 'user_id', 'position'];
  c_child_tables constant text[] := ARRAY[
    'contact_timeline', 'contact_attachments', 'custom_field_values', 'contact_enrichments',
    'deals', 'contact_agent_settings', 'emails', 'agent_logs', 'agent_threads', 'agent_runs',
    'autopilot_state', 'calendar_events', 'contact_notes', 'contact_tasks', 'sequence_enrollments'
  ];
  v_loser_count int := coalesce(array_length(p_losers, 1), 0);
  v_win jsonb;
  v_merged jsonb;
  v_rows jsonb := '{}'::jsonb;        -- id -> row snapshot
  v_row jsonb;
  v_loser uuid;
  v_key text;
  v_lkey text;
  v_nkey text;
  v_actual text;
  v_cur jsonb;
  v_val jsonb;
  v_set text := '';
  v_tbl text;
  v_col text;
  v_n int;
  v_total int;
  v_repointed jsonb := '{}'::jsonb;
  v_tid tid;
  v_snapshots jsonb := '[]'::jsonb;
  v_result jsonb;
  v_user uuid;
BEGIN
  IF p_winner IS NULL OR v_loser_count < 1 OR v_loser_count > 8 THEN
    RAISE EXCEPTION 'merge_contacts needs a winner and 1 to 8 other contacts';
  END IF;
  IF p_winner = ANY (p_losers) THEN
    RAISE EXCEPTION 'The winner cannot also be merged into itself';
  END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(p_losers) x) <> v_loser_count THEN
    RAISE EXCEPTION 'Duplicate ids in the contacts to merge';
  END IF;

  SELECT to_jsonb(c) INTO v_win FROM contacts c WHERE c.id = p_winner;
  IF v_win IS NULL THEN
    RAISE EXCEPTION 'Winner contact not found or not accessible';
  END IF;
  v_rows := jsonb_build_object(p_winner::text, v_win);
  v_merged := v_win;

  FOREACH v_loser IN ARRAY p_losers LOOP
    SELECT to_jsonb(c) INTO v_row FROM contacts c WHERE c.id = v_loser;
    IF v_row IS NULL THEN
      RAISE EXCEPTION 'Contact % not found or not accessible', v_loser;
    END IF;
    v_rows := v_rows || jsonb_build_object(v_loser::text, v_row);
    v_snapshots := v_snapshots || jsonb_build_array(v_row);

    FOR v_key IN SELECT jsonb_object_keys(v_row) LOOP
      v_lkey := lower(v_key);
      CONTINUE WHEN v_lkey = ANY (c_skip);
      v_cur := v_merged -> v_key;
      v_val := v_row -> v_key;
      CONTINUE WHEN public._merge_jsonb_empty(v_val);

      IF v_lkey IN ('tags', 'sources') AND jsonb_typeof(v_val) = 'array' THEN
        IF public._merge_jsonb_empty(v_cur) OR jsonb_typeof(v_cur) <> 'array' THEN
          v_merged := jsonb_set(v_merged, ARRAY[v_key], v_val);
        ELSE
          v_merged := jsonb_set(v_merged, ARRAY[v_key], (
            SELECT coalesce(jsonb_agg(e ORDER BY first_pos), '[]'::jsonb)
              FROM (
                SELECT e, min(pos) AS first_pos
                  FROM jsonb_array_elements(v_cur || v_val) WITH ORDINALITY AS t(e, pos)
                 GROUP BY e
              ) s
          ));
        END IF;
      ELSIF v_lkey IN ('socialprofiles', 'customfields', 'social_profiles', 'custom_fields')
            AND jsonb_typeof(v_val) = 'object' THEN
        IF jsonb_typeof(v_cur) = 'object' THEN
          v_merged := jsonb_set(v_merged, ARRAY[v_key], v_val || v_cur);  -- existing keys win
        ELSE
          v_merged := jsonb_set(v_merged, ARRAY[v_key], v_val);
        END IF;
      ELSIF v_lkey = 'notes' AND jsonb_typeof(v_val) = 'string' THEN
        IF public._merge_jsonb_empty(v_cur) THEN
          v_merged := jsonb_set(v_merged, ARRAY[v_key], v_val);
        ELSIF v_cur <> v_val THEN
          v_merged := jsonb_set(v_merged, ARRAY[v_key], to_jsonb((v_cur #>> '{}') || E'\n\n' || (v_val #>> '{}')));
        END IF;
      ELSIF v_lkey IN ('isfavorite', 'is_favorite') THEN
        IF v_val = 'true'::jsonb THEN
          v_merged := jsonb_set(v_merged, ARRAY[v_key], v_val);
        END IF;
      ELSIF public._merge_jsonb_empty(v_cur) THEN
        v_merged := jsonb_set(v_merged, ARRAY[v_key], v_val);
      END IF;
    END LOOP;
  END LOOP;

  -- Explicit per-field choices, part 1: {"field": "<record id>"}. Applied BEFORE the composite unions so a chosen primary email/phone
  -- is what the unions deduplicate against (the previous primary then becomes an extra instead of being lost).
  FOR v_key, v_cur IN SELECT key, value FROM jsonb_each(coalesce(p_overrides, '{}'::jsonb)) LOOP
    -- Override keys may be camelCase (firstName) while the table has firstname / first_name: match ignoring case and underscores.
    v_nkey := lower(replace(v_key, '_', ''));
    CONTINUE WHEN v_nkey IN ('additionalemails', 'additionalphones', 'links', 'address');
    v_row := v_rows -> (v_cur #>> '{}');
    CONTINUE WHEN v_row IS NULL;
    SELECT k INTO v_actual FROM jsonb_object_keys(v_row) k WHERE lower(replace(k, '_', '')) = v_nkey LIMIT 1;
    CONTINUE WHEN v_actual IS NULL OR lower(v_actual) = ANY (c_skip) OR lower(v_key) = ANY (c_skip);
    v_merged := jsonb_set(v_merged, ARRAY[v_actual], v_row -> v_actual);
  END LOOP;

  -- Composite fields: union the lists across ALL records (winner first) so no address, number or link is lost, and keep
  -- every merged-away primary email/phone as an extra (mirrors mergeContactRecords in src/lib/merge/mergeContacts.ts).
  -- Overrides below can still force one record's value.
  IF v_win ? 'additional_emails' THEN
    v_merged := jsonb_set(v_merged, ARRAY['additional_emails'], (
      WITH ids AS (SELECT u.id, u.ord FROM unnest(ARRAY[p_winner] || p_losers) WITH ORDINALITY AS u(id, ord)),
      cand AS (
        SELECT lower(btrim(e.value ->> 'value')) AS val, coalesce(nullif(btrim(e.value ->> 'label'), ''), 'Other') AS lbl, ids.ord * 1000 + e.pos AS ord
          FROM ids,
               jsonb_array_elements(CASE WHEN jsonb_typeof(v_rows -> (ids.id::text) -> 'additional_emails') = 'array'
                                         THEN v_rows -> (ids.id::text) -> 'additional_emails' ELSE '[]'::jsonb END) WITH ORDINALITY AS e(value, pos)
        UNION ALL
        SELECT lower(btrim(v_rows -> (ids.id::text) ->> 'email')), 'Other', 1000000 + ids.ord FROM ids
      ),
      dedup AS (
        SELECT DISTINCT ON (val) val, lbl, ord FROM cand
         WHERE val IS NOT NULL AND val <> '' AND val <> coalesce(lower(btrim(v_merged ->> 'email')), '')
         ORDER BY val, ord
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('label', lbl, 'value', val) ORDER BY ord), '[]'::jsonb)
        FROM (SELECT * FROM dedup ORDER BY ord LIMIT 20) d
    ));
  END IF;

  IF v_win ? 'additional_phones' THEN
    v_merged := jsonb_set(v_merged, ARRAY['additional_phones'], (
      WITH ids AS (SELECT u.id, u.ord FROM unnest(ARRAY[p_winner] || p_losers) WITH ORDINALITY AS u(id, ord)),
      cand AS (
        SELECT btrim(e.value ->> 'value') AS val, coalesce(nullif(btrim(e.value ->> 'label'), ''), 'Other') AS lbl, ids.ord * 1000 + e.pos AS ord
          FROM ids,
               jsonb_array_elements(CASE WHEN jsonb_typeof(v_rows -> (ids.id::text) -> 'additional_phones') = 'array'
                                         THEN v_rows -> (ids.id::text) -> 'additional_phones' ELSE '[]'::jsonb END) WITH ORDINALITY AS e(value, pos)
        UNION ALL
        SELECT btrim(v_rows -> (ids.id::text) ->> 'phone'), 'Other', 1000000 + ids.ord FROM ids
      ),
      keyed AS (SELECT val, lbl, ord, regexp_replace(coalesce(val, ''), '\D', '', 'g') AS k FROM cand),
      dedup AS (
        SELECT DISTINCT ON (k) val, lbl, ord FROM keyed
         WHERE k <> '' AND k <> regexp_replace(coalesce(v_merged ->> 'phone', ''), '\D', '', 'g')
         ORDER BY k, ord
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('label', lbl, 'value', val) ORDER BY ord), '[]'::jsonb)
        FROM (SELECT * FROM dedup ORDER BY ord LIMIT 20) d
    ));
  END IF;

  IF v_win ? 'links' THEN
    v_merged := jsonb_set(v_merged, ARRAY['links'], (
      WITH ids AS (SELECT u.id, u.ord FROM unnest(ARRAY[p_winner] || p_losers) WITH ORDINALITY AS u(id, ord)),
      cand AS (
        SELECT btrim(e.value ->> 'url') AS url, coalesce(nullif(btrim(e.value ->> 'label'), ''), 'Website') AS lbl, ids.ord * 1000 + e.pos AS ord
          FROM ids,
               jsonb_array_elements(CASE WHEN jsonb_typeof(v_rows -> (ids.id::text) -> 'links') = 'array'
                                         THEN v_rows -> (ids.id::text) -> 'links' ELSE '[]'::jsonb END) WITH ORDINALITY AS e(value, pos)
      ),
      dedup AS (
        SELECT DISTINCT ON (lower(rtrim(url, '/'))) url, lbl, ord FROM cand
         WHERE url IS NOT NULL AND url <> ''
         ORDER BY lower(rtrim(url, '/')), ord
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('label', lbl, 'url', url) ORDER BY ord), '[]'::jsonb)
        FROM (SELECT * FROM dedup ORDER BY ord LIMIT 20) d
    ));
  END IF;

  -- Explicit per-field choices, part 2: the composite fields themselves (a forced list replaces the union).
  FOR v_key, v_cur IN SELECT key, value FROM jsonb_each(coalesce(p_overrides, '{}'::jsonb)) LOOP
    -- Override keys may be camelCase (firstName) while the table has firstname / first_name: match ignoring case and underscores.
    v_nkey := lower(replace(v_key, '_', ''));
    CONTINUE WHEN v_nkey NOT IN ('additionalemails', 'additionalphones', 'links', 'address');
    v_row := v_rows -> (v_cur #>> '{}');
    CONTINUE WHEN v_row IS NULL;
    SELECT k INTO v_actual FROM jsonb_object_keys(v_row) k WHERE lower(replace(k, '_', '')) = v_nkey LIMIT 1;
    CONTINUE WHEN v_actual IS NULL OR lower(v_actual) = ANY (c_skip) OR lower(v_key) = ANY (c_skip);
    v_merged := jsonb_set(v_merged, ARRAY[v_actual], v_row -> v_actual);
  END LOOP;

  IF p_dry_run THEN
    RETURN jsonb_build_object('dry_run', true, 'winner_id', p_winner, 'merged', v_merged);
  END IF;

  -- 0. A loser enrolled in a sequence the winner already has an enrollment in (ANY status: active, paused, completed,
  --    failed, cancelled) is dropped, so merging cannot make the winner receive the same sequence twice. Every other
  --    enrollment is re-pointed to the winner below
  --    (sequence_enrollments.contact_id is ON DELETE CASCADE: without this the outreach would silently stop).
  IF to_regclass('public.sequence_enrollments') IS NOT NULL THEN
    DELETE FROM sequence_enrollments le
     WHERE le.contact_id = ANY (p_losers)
       AND EXISTS (
         SELECT 1 FROM sequence_enrollments we
          WHERE we.contact_id = p_winner
            AND we.sequence_id = le.sequence_id
       );
  END IF;

  -- 1. Re-point related rows (before deleting the losers so ON DELETE CASCADE can't remove them).
  -- The explicit list keeps the original order; every OTHER table with a single-column foreign key to contacts(id) that
  -- cascades on delete (tasks, notes, agent_memory, contact_files, unified_messages, ...) is discovered from the catalog,
  -- so a newly added child table can never be silently deleted by a merge.
  FOR v_tbl IN
    SELECT t FROM (
      SELECT x AS t, 0 AS o FROM unnest(c_child_tables) x
      UNION
      SELECT cl.relname::text, 1
        FROM pg_constraint con
        JOIN pg_class cl ON cl.oid = con.conrelid AND cl.relkind = 'r'
        JOIN pg_namespace ns ON ns.oid = cl.relnamespace AND ns.nspname = 'public'
       WHERE con.contype = 'f' AND con.confrelid = 'public.contacts'::regclass
         AND con.confdeltype = 'c' AND array_length(con.conkey, 1) = 1
         AND cl.relname <> 'contacts' AND cl.relname <> ALL (c_child_tables)
    ) q ORDER BY o, t
  LOOP
    CONTINUE WHEN to_regclass(format('public.%I', v_tbl)) IS NULL;
    -- Most child tables reference the contact through `contact_id`; autopilot_state and agent_threads use `lead_id`;
    -- anything else is found through its foreign key.
    SELECT column_name INTO v_col FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = v_tbl AND column_name IN ('contact_id', 'lead_id') AND data_type = 'uuid'
     ORDER BY (column_name = 'contact_id') DESC LIMIT 1;
    IF v_col IS NULL THEN
      SELECT att.attname::text INTO v_col
        FROM pg_constraint con
        JOIN pg_class cl ON cl.oid = con.conrelid
        JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
       WHERE con.contype = 'f' AND con.confrelid = 'public.contacts'::regclass AND array_length(con.conkey, 1) = 1
         AND cl.relname = v_tbl AND cl.relnamespace = 'public'::regnamespace LIMIT 1;
    END IF;
    CONTINUE WHEN v_col IS NULL;
    v_n := 0;
    FOR v_tid IN EXECUTE format('SELECT ctid FROM public.%I WHERE %I = ANY ($1)', v_tbl, v_col) USING p_losers LOOP
      BEGIN
        EXECUTE format('UPDATE public.%I SET %I = $1 WHERE ctid = $2', v_tbl, v_col) USING p_winner, v_tid;
        v_n := v_n + 1;
      EXCEPTION WHEN unique_violation THEN
        -- the winner already has an equivalent row: keep the winner's, drop the loser's
        EXECUTE format('DELETE FROM public.%I WHERE ctid = $1', v_tbl) USING v_tid;
      END;
    END LOOP;
    IF v_n > 0 THEN
      v_repointed := v_repointed || jsonb_build_object(v_tbl, v_n);
    END IF;
  END LOOP;

  -- 2. Remove the merged contacts (frees unique values such as email for the winner).
  DELETE FROM contacts WHERE id = ANY (p_losers);
  GET DIAGNOSTICS v_total = ROW_COUNT;
  IF v_total <> v_loser_count THEN
    RAISE EXCEPTION 'Could not remove all merged contacts (%/% removed)', v_total, v_loser_count;
  END IF;

  -- 3. Write the merged values onto the winner (only real columns that changed).
  FOR v_key IN SELECT jsonb_object_keys(v_merged) LOOP
    CONTINUE WHEN lower(v_key) = ANY (c_skip);
    CONTINUE WHEN (v_merged -> v_key) IS NOT DISTINCT FROM (v_win -> v_key);
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'contacts' AND column_name = v_key
    );
    v_set := v_set || CASE WHEN v_set = '' THEN '' ELSE ', ' END
             || format('%I = (jsonb_populate_record(NULL::public.contacts, $2)).%I', v_key, v_key);
  END LOOP;
  IF v_set <> '' THEN
    EXECUTE 'UPDATE public.contacts SET ' || v_set || ' WHERE id = $1' USING p_winner, v_merged;
  END IF;

  -- 4. Audit trail on the winner.
  v_user := coalesce(auth.uid(), nullif(v_win ->> 'user_id', '')::uuid);
  IF to_regclass('public.contact_timeline') IS NOT NULL AND v_user IS NOT NULL THEN
    EXECUTE 'INSERT INTO public.contact_timeline (contact_id, user_id, activity_type, description, metadata, user_name)
             VALUES ($1, $2, ''merged'', $3, $4, ''Merge'')'
      USING p_winner, v_user,
            format('Merged %s contact(s) into this record', v_loser_count),
            jsonb_build_object('merged_ids', to_jsonb(p_losers), 'snapshots', v_snapshots, 'repointed', v_repointed);
  END IF;

  SELECT jsonb_build_object(
           'dry_run', false,
           'winner_id', p_winner,
           'merged_count', v_loser_count,
           'repointed', v_repointed,
           'merged', to_jsonb(c))
    INTO v_result FROM contacts c WHERE c.id = p_winner;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_contacts(uuid, uuid[], jsonb, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_contact_duplicates(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.merge_contacts(uuid, uuid[], jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.find_contact_duplicates(uuid[]) TO authenticated;
