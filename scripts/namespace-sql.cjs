#!/usr/bin/env node
/**
 * Rewrites this repo's migrations so they install into their own Postgres schema (default `smartcrm`) instead of `public`.
 * Use it when SmartCRM must share a Supabase project with other apps whose `public` tables collide (see
 * docs/SUPABASE_SHARED_PROJECT_DIFF.md). The source migrations stay untouched, so a dedicated project still installs into `public`.
 *
 *   node scripts/namespace-sql.cjs [schema] [outDir]     # writes <outDir>/<file>.sql for every migration plus a final grants file
 *
 * What changes in each file: a header (`CREATE SCHEMA`, `SET LOCAL search_path = <schema>, extensions, public`), every
 * `public.<name>` / `'public.%I'` / `'public'` literal that names the schema, and `SET search_path = public...` on functions.
 * `TO public` (the Postgres role) is deliberately left alone.
 */
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.resolve(__dirname, '../supabase/migrations');

function namespaceSql(sql, schema = 'smartcrm') {
  const out = sql
    // public.table, public.%I (format strings), "public"."x" is not used in this repo
    .replace(/(?<![\w".])public\.(?=[A-Za-z_"%])/g, `${schema}.`)
    // the schema name as a literal: table_schema = 'public', nspname = 'public', schemaname = 'public'
    .replace(/'public'/g, `'${schema}'`)
    // shared projects keep extensions out of `public`: install pgvector into `extensions` (already on every Supabase search_path)
    .replace(/(create\s+extension\s+if\s+not\s+exists\s+"?vector"?)(\s*;)/gi, '$1 WITH SCHEMA extensions$2')
    // catalog guards ("does this column/policy already exist?") must look at OUR schema, not at same-named tables of other apps
    .replace(/(information_schema\.columns(?:\s+(?!WHERE\b)\w+)?\s+WHERE\s+)(?![^;]{0,400}?table_schema)/gi, `$1table_schema = '${schema}' AND `)
    .replace(/(FROM\s+pg_policies(?:\s+(?!WHERE\b)\w+)?\s+WHERE\s+)(?![^;]{0,400}?schemaname)/gi, `$1schemaname = '${schema}' AND `)
    // unqualified DROP INDEX would hit another app's same-named index if ours were missing: always qualify
    .replace(/(DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+))(?!(?:"[^"]+"|\w+)\.)/gi, `$1${schema}.`)
    // function search paths keep public (and extensions) AFTER our schema
    .replace(/(search_path\s*(?:=|TO)\s*)public\s*,\s*extensions/gi, `$1${schema}, public, extensions`)
    .replace(/(search_path\s*(?:=|TO)\s*)public(?![\w,])/gi, `$1${schema}, public`);
  return `CREATE SCHEMA IF NOT EXISTS ${schema};\nSET LOCAL search_path = ${schema}, extensions, public;\n${out}`;
}

/** Final step: API access. Only tables with RLS enabled are granted to API roles; the rest are reported and left closed. */
function grantsSql(schema = 'smartcrm') {
  return `-- ${schema} API access (generated). Tables without row level security are NOT granted to anon/authenticated.
SET LOCAL search_path = ${schema}, extensions, public;
GRANT USAGE ON SCHEMA ${schema} TO anon, authenticated, service_role;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '${schema}' AND c.relkind = 'r' LOOP
    EXECUTE format('GRANT ALL ON ${schema}.%I TO service_role', r.relname);
    IF r.relrowsecurity THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ${schema}.%I TO authenticated', r.relname);
    ELSE
      RAISE NOTICE 'table ${schema}.% has no RLS: not granted to authenticated', r.relname;
    END IF;
  END LOOP;
END $$;
GRANT SELECT ON ${schema}.tooltip_categories, ${schema}.tooltip_configurations TO anon;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO authenticated, service_role;
-- Functions: nothing is callable by anon/authenticated unless listed. The SECURITY DEFINER helpers (update_contact_status, write_score, ...) stay service_role only.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA ${schema} FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${schema} TO service_role;
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = '${schema}' AND p.proname IN ('merge_contacts', 'find_contact_duplicates', 'match_contacts', 'unindexed_contact_count', '_merge_jsonb_empty', '_contact_edited_at') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
  END LOOP;
END $$;
`;
}

function namespacedMigrations(schema = 'smartcrm') {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const list = files.map((file) => ({ file, sql: namespaceSql(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'), schema) }));
  list.push({ file: `99999999999999_${schema}_api_grants.sql`, sql: grantsSql(schema) });
  return list;
}

module.exports = { namespaceSql, grantsSql, namespacedMigrations };

if (require.main === module) {
  const schema = process.argv[2] || 'smartcrm';
  const outDir = path.resolve(process.argv[3] || path.join('supabase', 'namespaced', schema));
  fs.mkdirSync(outDir, { recursive: true });
  for (const m of namespacedMigrations(schema)) fs.writeFileSync(path.join(outDir, m.file), m.sql);
  console.log(`wrote ${namespacedMigrations(schema).length} files to ${outDir}`);
}
