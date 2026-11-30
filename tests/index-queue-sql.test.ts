// @vitest-environment node
// Runs the real index-queue migration in PGlite against BOTH contacts schemas (002-style `updatedat`, newer `updated_at`).
import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const migration = readFileSync(resolve(__dirname, '../supabase/migrations/20260401002200_contact_index_queue.sql'), 'utf8');
const U = '00000000-0000-0000-0000-0000000000aa';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

async function setup(timestampColumn: 'updatedat' | 'updated_at') {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${U}'::uuid $$;
    CREATE TABLE contacts (id uuid PRIMARY KEY, user_id uuid, name text, deleted_at timestamptz, ${timestampColumn} timestamptz DEFAULT now());
    CREATE TABLE contact_embeddings (contact_id uuid PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE, user_id uuid, embedding text, content_hash text,
      updated_at timestamptz NOT NULL DEFAULT now());
    CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
  `);
  await db.exec(migration);
  await db.exec(`
    INSERT INTO contacts (id, user_id, name, ${timestampColumn}) VALUES
      ('${id(1)}', '${U}', 'never indexed', '2026-01-01'),
      ('${id(2)}', '${U}', 'indexed and current', '2026-01-01'),
      ('${id(3)}', '${U}', 'edited after indexing', '2026-03-01'),
      ('${id(4)}', '${id(99)}', 'someone elses, never indexed', '2026-01-01');
    INSERT INTO contacts (id, user_id, name, deleted_at, ${timestampColumn}) VALUES ('${id(5)}', '${U}', 'trashed', now(), '2026-01-01');
    INSERT INTO contact_embeddings (contact_id, user_id, embedding, content_hash, updated_at) VALUES
      ('${id(2)}', '${U}', '[]', 'h', '2026-02-01'), ('${id(3)}', '${U}', '[]', 'h', '2026-02-01');
  `);
  return db;
}

describe.each([['updatedat' as const], ['updated_at' as const]])('index queue functions with contacts.%s', (col) => {
  it('unindexed_contact_count counts the caller\'s never-indexed and edited-since contacts, not trashed or others\'', async () => {
    const db = await setup(col);
    const r = await db.query<{ n: number }>(`SELECT unindexed_contact_count() AS n`);
    expect(r.rows[0]!.n).toBe(2); // id(1) never indexed + id(3) edited after its embedding
  });

  it('contacts_needing_embedding lists them across users (service role scan), excluding trashed', async () => {
    const db = await setup(col);
    const r = await db.query<{ id: string; user_id: string }>(`SELECT id, user_id FROM contacts_needing_embedding(100)`);
    expect(r.rows.map((x) => x.id).sort()).toEqual([id(1), id(3), id(4)]);
    expect(r.rows.find((x) => x.id === id(4))!.user_id).toBe(id(99));
  });
});
