/*
  # Fix: every UPDATE on contacts failed on a database built from this migration chain

  `002_create_contacts_table.sql` creates `updatedAt` unquoted, so the column is `updatedat`. Two later migrations replaced the
  trigger functions `update_updated_at_column()` and `update_timestamp()` with versions that assign `NEW.updated_at`, so any UPDATE
  on `contacts` (inline edit, merge, soft delete, reorder) raised:  record "new" has no field "updated_at".

  Both functions now stamp whichever of `updated_at` / `updatedat` the row has (via jsonb_populate_record, since a plpgsql
  record field cannot be chosen dynamically). Tables that have neither column are left untouched. Behaviour for snake_case
  tables is unchanged.
*/
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  j jsonb := to_jsonb(NEW);
BEGIN
  IF j ? 'updated_at' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('updated_at', now()));
  ELSIF j ? 'updatedat' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('updatedat', now()));
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION update_timestamp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  j jsonb := to_jsonb(NEW);
BEGIN
  IF j ? 'updated_at' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('updated_at', now()));
  ELSIF j ? 'updatedat' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('updatedat', now()));
  END IF;
  RETURN NEW;
END;
$$;
