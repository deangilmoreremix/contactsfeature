/*
  # Background semantic-search indexing queue

  Semantic search used to scan every contact on each search to find the ones missing an embedding. These two
  functions move that work off the search path:

  - `unindexed_contact_count()` (SECURITY INVOKER, RLS-scoped to auth.uid()): how many of the caller's contacts have
    no embedding or an embedding older than the last edit. Used by the search response (`pending`).
  - `contacts_needing_embedding(max_rows)` (SECURITY INVOKER, service role only): the same anti-join across users, used
    by the scheduled indexer (`ai-index-scheduled`) to build OpenAI Batch embedding jobs.

  Both rely on idx `contact_embeddings_pkey (contact_id)`.
*/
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
    AND (e.contact_id IS NULL OR e.updated_at < c.updated_at);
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
    AND (e.contact_id IS NULL OR e.updated_at < c.updated_at)
  ORDER BY c.updated_at ASC
  LIMIT least(greatest(max_rows, 1), 5000);
$$;

REVOKE ALL ON FUNCTION contacts_needing_embedding(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION contacts_needing_embedding(integer) TO service_role;
