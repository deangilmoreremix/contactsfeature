/*
  # Background semantic-search indexing queue

  Semantic search used to scan every contact on each search to find the ones missing an embedding. These two
  functions move that work off the search path:

  - `unindexed_contact_count()` (SECURITY INVOKER, RLS-scoped to auth.uid()): how many of the caller's contacts have
    no embedding or an embedding older than the last edit. Used by the search response (`pending`).
  - `contacts_needing_embedding(max_rows)` (SECURITY INVOKER, service role only): the same anti-join across users, used
    by the scheduled indexer (`ai-index-scheduled`) to build OpenAI Batch embedding jobs.

  Both rely on idx `contact_embeddings_pkey (contact_id)`.

  Schema drift: databases created from 002_create_contacts_table.sql have the contact timestamp as `updatedat`
  (unquoted camelCase folds to lowercase), newer ones as `updated_at`. The "edited since indexed" check therefore
  reads the timestamp through to_jsonb(), which works for either name and keeps these functions creatable everywhere.
*/

CREATE OR REPLACE FUNCTION _contact_edited_at(c contacts)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(nullif(to_jsonb(c) ->> 'updated_at', ''), nullif(to_jsonb(c) ->> 'updatedat', ''))::timestamptz
$$;
CREATE OR REPLACE FUNCTION unindexed_contact_count()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT count(*)::int
  FROM contacts c
  LEFT JOIN contact_embeddings e ON e.contact_id = c.id
  WHERE c.user_id = (SELECT auth.uid())
    AND c.deleted_at IS NULL
    AND (e.contact_id IS NULL OR e.updated_at < _contact_edited_at(c));
$$;

CREATE OR REPLACE FUNCTION contacts_needing_embedding(max_rows integer DEFAULT 2000)
RETURNS TABLE (id uuid, user_id uuid)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT c.id, c.user_id
  FROM contacts c
  LEFT JOIN contact_embeddings e ON e.contact_id = c.id
  WHERE c.deleted_at IS NULL
    AND c.user_id IS NOT NULL
    AND (e.contact_id IS NULL OR e.updated_at < _contact_edited_at(c))
  ORDER BY c.id
  LIMIT least(greatest(max_rows, 1), 5000);
$$;

REVOKE ALL ON FUNCTION contacts_needing_embedding(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION contacts_needing_embedding(integer) TO service_role;
