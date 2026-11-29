/**
 * Offline rehearsal of supabase/migrations against a baseline shaped like the SHARED "VideoRemix Product" project
 * (read-only snapshot taken with the Supabase MCP, 2026-11-29): its own `contacts`/`deals`/`calendar_events`/`workflows`
 * tables with snake_case columns and open policies, other-app `tasks`/`notes`/`contact_notes`, Clerk-style tenancy helpers.
 *
 * It replays every repo migration in order, one implicit transaction per file (like apply_migration), and reports which
 * files apply. PGlite has no pgvector, so `vector(1536)` becomes `text` and the HNSW index and `extension vector` are
 * dropped (structure, RLS and collisions are what is rehearsed, not similarity maths).
 */
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { createRequire } from 'module';

const nodeRequire = createRequire(import.meta.url);

export const MIGRATIONS_DIR = resolve(__dirname, '../../supabase/migrations');

export const PLATFORM_STUBS_SQL = `
CREATE SCHEMA IF NOT EXISTS auth; CREATE SCHEMA IF NOT EXISTS storage; CREATE SCHEMA IF NOT EXISTS extensions;
DO $$ BEGIN
  CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

CREATE FUNCTION public.app_tenant() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'tenant_id', ''), 'public') $$;
CREATE FUNCTION public.crm_set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
CREATE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

`;

export const LIVE_TABLES_SQL = `-- other apps' tables that live ones point at
CREATE TABLE public.bi_contacts (id uuid PRIMARY KEY);
CREATE TABLE public.records (id text PRIMARY KEY);
CREATE TABLE public.workspaces (id text PRIMARY KEY);
CREATE TABLE public.users (clerk_id text PRIMARY KEY);
CREATE TABLE public.voice_projects (id text PRIMARY KEY);

CREATE TABLE public.contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), first_name text NOT NULL DEFAULT '', last_name text NOT NULL DEFAULT '', name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '', phone text, title text NOT NULL DEFAULT '', company text NOT NULL DEFAULT '', industry text, avatar_src text, avatar text,
  sources text[] NOT NULL DEFAULT '{}', interest_level text NOT NULL DEFAULT 'medium', status text NOT NULL DEFAULT 'lead', tags text[] NOT NULL DEFAULT '{}',
  notes text, social_profiles jsonb NOT NULL DEFAULT '{}', custom_fields jsonb NOT NULL DEFAULT '{}', is_favorite boolean NOT NULL DEFAULT false, ai_score integer,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), user_id uuid, next_follow_up date,
  is_sample boolean NOT NULL DEFAULT false, position double precision,
  CONSTRAINT contacts_interest_level_check CHECK (interest_level = ANY (ARRAY['hot','warm','medium','cold'])),
  CONSTRAINT contacts_status_check CHECK (status = ANY (ARRAY['lead','prospect','customer','churned','active','pending','inactive'])));
CREATE INDEX idx_contacts_user_id ON public.contacts (user_id);
CREATE TRIGGER set_contacts_updated_at BEFORE UPDATE ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.crm_set_updated_at();
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_all_contacts ON public.contacts FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

CREATE TABLE public.deals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company text NOT NULL DEFAULT '', value text NOT NULL DEFAULT '0', probability text NOT NULL DEFAULT '0', due_date text,
  contact_id uuid, status text NOT NULL DEFAULT 'offline', stage text NOT NULL DEFAULT 'prospecting', priority text NOT NULL DEFAULT 'medium', ai_prediction integer,
  description text, notes text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), user_id uuid, title text,
  is_sample boolean NOT NULL DEFAULT false, position double precision, is_favorite boolean NOT NULL DEFAULT false,
  CONSTRAINT deals_priority_check CHECK (priority = ANY (ARRAY['low','medium','high'])),
  CONSTRAINT deals_stage_check CHECK (stage = ANY (ARRAY['prospecting','qualification','proposal','negotiation','closed-won','closed-lost'])),
  CONSTRAINT deals_status_check CHECK (status = ANY (ARRAY['online','offline'])));
ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_all_deals ON public.deals FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

CREATE TABLE public.calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL DEFAULT '', description text, start_date timestamptz NOT NULL, end_date timestamptz,
  is_all_day boolean NOT NULL DEFAULT false, location text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid DEFAULT auth.uid(), is_canceled boolean DEFAULT false, conference_solution text, conference_link text, visibility text DEFAULT 'SHARE_EVERYTHING',
  participants jsonb DEFAULT '[]', time_zone text, is_sample boolean NOT NULL DEFAULT false, position double precision, ical_uid text, recurrence_rule text,
  CONSTRAINT calendar_events_visibility_check CHECK (visibility = ANY (ARRAY['SHARE_EVERYTHING','METADATA'])));
ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY open_all_calendar_events ON public.calendar_events FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

CREATE TABLE public.workflows (id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), user_id text NOT NULL, name text NOT NULL, data jsonb, edges jsonb, category text DEFAULT 'General',
  thumbnail text, is_published boolean DEFAULT false, is_template boolean DEFAULT false, created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now());
ALTER TABLE public.workflows ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.tasks (id text PRIMARY KEY, content text NOT NULL, deadline timestamp, is_completed boolean NOT NULL DEFAULT false, completed_at timestamp,
  workspace_id text NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE, created_by text, created_at timestamp NOT NULL DEFAULT now());
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.notes (id text PRIMARY KEY, record_id text NOT NULL REFERENCES public.records(id) ON DELETE CASCADE, title text NOT NULL DEFAULT '', content jsonb,
  created_by text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.contact_notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_id uuid NOT NULL REFERENCES public.bi_contacts(id) ON DELETE CASCADE,
  body text NOT NULL, created_at timestamptz DEFAULT now(), tenant_id text NOT NULL DEFAULT public.app_tenant());
ALTER TABLE public.contact_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY contact_notes_tenant ON public.contact_notes FOR ALL TO anon, authenticated USING (tenant_id = public.app_tenant()) WITH CHECK (tenant_id = public.app_tenant());

CREATE TABLE public.ai_usage_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id text, user_id text, model_id text, feature_used text, tokens_used integer,
  cost numeric, response_time_ms integer, success boolean DEFAULT true, created_at timestamptz DEFAULT now(), tenant_id text NOT NULL DEFAULT public.app_tenant());
ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_usage_logs_tenant ON public.ai_usage_logs FOR ALL TO anon, authenticated USING (tenant_id = public.app_tenant()) WITH CHECK (tenant_id = public.app_tenant());
CREATE TABLE public.generated_images (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), url text NOT NULL, prompt text NOT NULL, user_id text NOT NULL REFERENCES public.users(clerk_id) ON DELETE CASCADE,
  model text, size text, quality text, format text, compression integer, background text, action text, previous_response_id text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.generated_images ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.voice_jobs (id text PRIMARY KEY DEFAULT gen_random_uuid()::text, clerk_user_id text NOT NULL, project_id text REFERENCES public.voice_projects(id) ON DELETE CASCADE,
  type text NOT NULL, status text NOT NULL DEFAULT 'pending', progress integer, input_params jsonb, result_url text, error text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, input jsonb, output_asset_id uuid);
ALTER TABLE public.voice_jobs ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
`;

export const LIVE_BASELINE_SQL = PLATFORM_STUBS_SQL + LIVE_TABLES_SQL;
/** pgvector is unavailable in PGlite: keep the structure, replace the type, drop the HNSW index. */
export function stubVector(sql: string): string {
  return sql
    .replace(/create\s+extension\s+if\s+not\s+exists\s+"?vector"?[^;]*;/gi, '')
    .replace(/create\s+index\s+(if\s+not\s+exists\s+)?\w+\s+on\s+\w+\s+using\s+hnsw[\s\S]*?;/gi, '')
    .replace(/vector\(\d+\)/gi, 'text');
}

const OPERATOR_STUB = `
CREATE FUNCTION public.rehearsal_cosine(a text, b text) RETURNS float8 LANGUAGE sql IMMUTABLE AS $$ SELECT 0::float8 $$;
CREATE OPERATOR public.<=> (LEFTARG = text, RIGHTARG = text, FUNCTION = public.rehearsal_cosine);
`;

export interface RehearsalRow { file: string; ok: boolean; error?: string }

async function makeDb(sql: string): Promise<PGlite> {
  const db = new PGlite({ extensions: { uuid_ossp, pgcrypto, pg_trgm } });
  await db.exec('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE EXTENSION IF NOT EXISTS pgcrypto;');
  await db.exec(sql);
  await db.exec(OPERATOR_STUB);
  return db;
}

/** Baseline that mimics the shared project (its own tables, policies, tenancy helpers). */
export const makeLiveShapedDb = () => makeDb(LIVE_BASELINE_SQL);
/** Control: only platform stubs (auth, storage, roles) — what a brand-new Supabase project looks like. */
export const makeCleanDb = () => makeDb(PLATFORM_STUBS_SQL);

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
}

/** Replays every migration file; a failing file is rolled back and the replay continues so ALL failures are visible. */
export async function replayMigrations(db: PGlite, only?: (file: string) => boolean): Promise<RehearsalRow[]> {
  const rows: RehearsalRow[] = [];
  for (const file of migrationFiles()) {
    if (only && !only(file)) continue;
    const sql = stubVector(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
    try {
      await db.exec(sql);
      rows.push({ file, ok: true });
    } catch (err) {
      try { await db.exec('ROLLBACK'); } catch { /* not in a transaction */ }
      rows.push({ file, ok: false, error: String((err as Error).message).split('\n')[0] });
    }
  }
  return rows;
}

/** Replays the chain rewritten into its own schema (scripts/namespace-sql.cjs) plus the final API-grants file. */
export async function replayNamespaced(db: PGlite, schema = 'smartcrm'): Promise<RehearsalRow[]> {
  const { namespacedMigrations } = nodeRequire('../../scripts/namespace-sql.cjs') as { namespacedMigrations: (s: string) => Array<{ file: string; sql: string }> };
  const rows: RehearsalRow[] = [];
  for (const { file, sql } of namespacedMigrations(schema)) {
    try {
      await db.exec(stubVector(sql));
      rows.push({ file, ok: true });
    } catch (err) {
      try { await db.exec('ROLLBACK'); } catch { /* not in a transaction */ }
      rows.push({ file, ok: false, error: String((err as Error).message).split('\n')[0] });
    }
  }
  return rows;
}

/** Everything about one schema that another app could notice: relations, columns, policies, functions, triggers, indexes, grants. */
export async function snapshotSchema(db: PGlite, schema: string): Promise<string> {
  const q = async (sql: string) => JSON.stringify((await db.query(sql, [schema])).rows);
  const parts = await Promise.all([
    q(`select c.relname, c.relkind, c.relrowsecurity, (select string_agg(a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull, ',' order by a.attnum) from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped) cols from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname=$1 and c.relkind in ('r','v','S') order by 1`),
    q(`select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname=$1 order by 1,2`),
    q(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(p.prosrc) src from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname=$1 order by 1,2`),
    q(`select event_object_table, trigger_name, action_statement from information_schema.triggers where trigger_schema=$1 order by 1,2`),
    q(`select tablename, indexname, indexdef from pg_indexes where schemaname=$1 order by 1,2`),
    q(`select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema=$1 order by 1,2,3`),
  ]);
  return parts.join('\n');
}
