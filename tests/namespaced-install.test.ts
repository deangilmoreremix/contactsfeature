// @vitest-environment node
/**
 * Installing SmartCRM into its own schema inside a shared Supabase project: the whole chain (rewritten by scripts/namespace-sql.cjs)
 * must apply on a baseline shaped like that project AND leave its `public` schema exactly as it was.
 */
import { createRequire } from 'node:module';
import { describe, it, expect, vi, beforeAll } from 'vitest';
vi.setConfig({ testTimeout: 300000, hookTimeout: 300000 });
import type { PGlite } from '@electric-sql/pglite';
import { makeCleanDb, makeLiveShapedDb, migrationFiles, replayNamespaced, snapshotSchema, type RehearsalRow } from './helpers/migrationRehearsal';

let db: PGlite;
let before = '';
let rows: RehearsalRow[] = [];

beforeAll(async () => {
  db = await makeLiveShapedDb();
  before = await snapshotSchema(db, 'public');
  rows = await replayNamespaced(db);
});

const nodeRequire = createRequire(import.meta.url);

describe('namespaced install into a live-shaped project', () => {
  it('applies every migration and the grants file', () => {
    const failed = rows.filter((r) => !r.ok);
    expect(failed).toEqual([]);
    expect(rows.length).toBe(migrationFiles().length + 1); // every migration + the generated grants file
  });

  it('leaves the existing public schema exactly as it was (tables, columns, policies, functions, triggers, indexes, grants)', async () => {
    expect(await snapshotSchema(db, 'public')).toBe(before);
  });

  it('creates SmartCRM\'s own tables in smartcrm, including ones whose names collide with other apps', async () => {
    const t = (await db.query<{ relname: string }>(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='smartcrm' and c.relkind='r'`)).rows.map((r) => r.relname);
    for (const name of ['contacts', 'deals', 'emails', 'tasks', 'notes', 'contact_notes', 'contact_embeddings', 'ai_usage_logs', 'adaptive_playbooks', 'inbound_webhook_tokens']) expect(t).toContain(name);
    // the colliding public tables keep their own shape
    const pubNotes = (await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_schema='public' and table_name='contact_notes'`)).rows.map((r) => r.column_name);
    expect(pubNotes).toContain('tenant_id');
  });

  it('nothing in smartcrm depends on a public function through triggers or policies', async () => {
    const trig = await db.query(`select c.relname, p.proname from pg_trigger tg join pg_class c on c.oid=tg.tgrelid join pg_namespace n on n.oid=c.relnamespace join pg_proc p on p.oid=tg.tgfoid join pg_namespace pn on pn.oid=p.pronamespace where n.nspname='smartcrm' and not tg.tgisinternal and pn.nspname='public'`);
    expect(trig.rows).toEqual([]);
    const pol = await db.query(`select tablename, policyname from pg_policies where schemaname='smartcrm' and (coalesce(qual,'')||coalesce(with_check,'')) like '%public.%'`);
    expect(pol.rows).toEqual([]);
  });

  it('API roles can only read/write smartcrm tables that have row level security', async () => {
    const r = await db.query<{ relname: string; rls: boolean; authed: boolean }>(`select c.relname, c.relrowsecurity rls, has_table_privilege('authenticated', c.oid, 'SELECT') authed from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='smartcrm' and c.relkind='r'`);
    const exposed = r.rows.filter((x) => x.authed && !x.rls).map((x) => x.relname);
    expect(exposed).toEqual([]);
  });

  it('merge_contacts works inside the schema and re-points children there, leaving public alone', async () => {
    const A = '00000000-0000-0000-0000-0000000000a1';
    const B = '00000000-0000-0000-0000-0000000000b1';
    const U = '00000000-0000-0000-0000-0000000000aa';
    await db.exec(`
      INSERT INTO auth.users (id, email) VALUES ('${U}', 'u@x.io');
      SET search_path = smartcrm, public;
      INSERT INTO smartcrm.contacts (id, firstname, lastname, name, email, title, company, user_id) VALUES ('${A}','Ada','L','Ada L','a@x.io','CTO','Acme','${U}'), ('${B}','Ada','Lovelace','Ada Lovelace','b@x.io','CTO','Acme','${U}');
      INSERT INTO smartcrm.deals (contact_id) VALUES ('${B}');
      SET search_path = public;
    `);
    const out = await db.query<{ r: { repointed: Record<string, number> } }>(`SELECT smartcrm.merge_contacts('${A}', ARRAY['${B}']::uuid[]) AS r`);
    expect(out.rows[0]!.r.repointed['deals']).toBe(1);
    expect((await db.query(`SELECT count(*)::int n FROM smartcrm.deals WHERE contact_id='${A}'`)).rows[0]).toEqual({ n: 1 });
    expect((await db.query(`SELECT count(*)::int n FROM public.deals`)).rows[0]).toEqual({ n: 0 });
  });
});

describe('namespaced install is independent of what other apps put in public', () => {
  it('gives the same smartcrm columns and policies on a clean and a live-shaped baseline', async () => {
    const shape = async (db: any) => {
      const cols = await db.query(`select table_name, column_name, data_type from information_schema.columns where table_schema='smartcrm' order by 1,2`);
      const pols = await db.query(`select tablename, policyname, cmd from pg_policies where schemaname='smartcrm' order by 1,2`);
      return JSON.stringify([cols.rows, pols.rows]);
    };
    const clean = await makeCleanDb();
    await replayNamespaced(clean);
    const live = await makeLiveShapedDb();
    await replayNamespaced(live);
    expect(await shape(live)).toEqual(await shape(clean));
  }, 120000);
});

describe('function privileges in the namespaced install', () => {
  it('lets signed-in users call only the app RPCs, never the SECURITY DEFINER helpers', async () => {
    const db = await makeLiveShapedDb();
    await replayNamespaced(db);
    const can = async (role: string, fn: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', $1::regprocedure, 'EXECUTE') ok`, [fn])).rows[0]!.ok;
    for (const fn of ['smartcrm.merge_contacts(uuid,uuid[],jsonb,boolean)', 'smartcrm.find_contact_duplicates(uuid[])', 'smartcrm.unindexed_contact_count()'])
      expect(await can('authenticated', fn)).toBe(true);
    for (const fn of ['smartcrm.update_contact_status(uuid,text)', 'smartcrm.write_score(uuid,integer)', 'smartcrm.save_activity(uuid,jsonb)', 'smartcrm.contacts_needing_embedding(integer)'])
      for (const role of ['anon', 'authenticated']) expect(await can(role, fn)).toBe(false);
    expect(await can('service_role', 'smartcrm.contacts_needing_embedding(integer)')).toBe(true);
  }, 120000);
});

describe('no leftover open policies', () => {
  it('only global reference data is readable by every signed-in user, and nothing but service_role writes unrestricted', async () => {
    const db = await makeLiveShapedDb();
    await replayNamespaced(db);
    const open = (await db.query<{ tablename: string; cmd: string; roles: string }>(
      `select tablename, cmd, roles::text roles from pg_policies where schemaname='smartcrm' and (qual='true' or with_check='true') order by 1,2`)).rows;
    const allowed = new Set(['agent_metadata', 'outbound_agents', 'playbooks', 'tooltip_categories', 'tooltip_configurations']);
    for (const r of open) {
      if (r.roles.includes('service_role')) continue;
      expect({ t: r.tablename, ok: allowed.has(r.tablename) && r.cmd === 'SELECT' }).toEqual({ t: r.tablename, ok: true });
    }
  }, 120000);
});

describe('DROP INDEX qualification', () => {
  const { namespaceSql } = nodeRequire('../scripts/namespace-sql.cjs') as { namespaceSql: (sql: string, schema?: string) => string };
  it('qualifies bare names and leaves already-qualified and quoted-qualified names alone', () => {
    const out = namespaceSql('DROP INDEX IF EXISTS idx_a;\nDROP INDEX IF EXISTS "my-idx";\nDROP INDEX IF EXISTS smartcrm.idx_b;\nDROP INDEX IF EXISTS "smartcrm"."My Index";\nDROP INDEX IF EXISTS "Other-Schema".idx_c;');
    expect(out).toContain('DROP INDEX IF EXISTS smartcrm.idx_a;');
    expect(out).toContain('DROP INDEX IF EXISTS smartcrm."my-idx";');
    expect(out).toContain('DROP INDEX IF EXISTS smartcrm.idx_b;');
    expect(out).toContain('DROP INDEX IF EXISTS "smartcrm"."My Index";');
    expect(out).toContain('DROP INDEX IF EXISTS "Other-Schema".idx_c;');
  });
});
