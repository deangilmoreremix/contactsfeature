// @vitest-environment node
// Applies the real storage.objects policies from the RLS migration in PGlite and checks who can read/delete what.
import { describe, it, expect, beforeAll, vi } from 'vitest';
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const sql = readFileSync(resolve(__dirname, '../supabase/migrations/20260401000000_fix_contact_enhancement_rls.sql'), 'utf8')
  .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const CA = '00000000-0000-0000-0000-0000000000c1'; // contact owned by A
const CB = '00000000-0000-0000-0000-0000000000c2'; // contact owned by B
let db: PGlite;

/** Statements of section 8 that create policies on storage.objects. */
const policies = sql.split(';').map((s) => s.trim()).filter((s) => /^CREATE POLICY "contact_attachments_\w+" ON storage\.objects/.test(s)).map((s) => `${s};`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE ROLE authenticated;
    CREATE TABLE contacts (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE contact_attachments (id serial PRIMARY KEY, contact_id uuid, file_path text);
    CREATE TABLE storage.objects (id serial PRIMARY KEY, bucket_id text, name text);
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
    GRANT USAGE ON SCHEMA auth, storage, public TO authenticated;
    GRANT ALL ON ALL TABLES IN SCHEMA public, storage TO authenticated;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public, storage TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth, storage TO authenticated;
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    INSERT INTO contacts VALUES ('${CA}', '${A}'), ('${CB}', '${B}');
    INSERT INTO storage.objects (bucket_id, name) VALUES
      ('contact-attachments', '${A}/new-layout.pdf'),        -- A's new-layout object
      ('contact-attachments', '${CA}/legacy-a.pdf'),         -- legacy object of A's contact
      ('contact-attachments', '${CB}/legacy-b.pdf'),         -- legacy object of B's contact
      ('contact-attachments', '${B}/new-b.pdf');
  `);
  for (const p of policies) await db.exec(p);
});

const as = async (uid: string, q: string) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('test.uid', '${uid}', false);`);
  try { return (await db.query<any>(q)).rows; } finally { await db.exec('RESET ROLE;'); }
};
const names = async (uid: string) => (await as(uid, `SELECT name FROM storage.objects ORDER BY name`)).map((r: any) => r.name.split('/').pop()).sort();

describe('contact-attachments storage policies', () => {
  it('found the four policies in the migration', () => {
    expect(policies).toHaveLength(4);
  });

  it('a user sees their own new-layout objects and the legacy objects of THEIR contacts, nothing else', async () => {
    expect(await names(A)).toEqual(['legacy-a.pdf', 'new-layout.pdf']);
    expect(await names(B)).toEqual(['legacy-b.pdf', 'new-b.pdf']);
  });

  it('a forged contact_attachments row pointing at another user\'s object grants nothing (the P1 case)', async () => {
    await db.exec(`INSERT INTO contact_attachments (contact_id, file_path) VALUES ('${CA}', '${CB}/legacy-b.pdf'), ('${CA}', '${B}/new-b.pdf')`);
    expect(await names(A)).toEqual(['legacy-a.pdf', 'new-layout.pdf']);
    const del = await as(A, `DELETE FROM storage.objects WHERE name IN ('${CB}/legacy-b.pdf', '${B}/new-b.pdf') RETURNING name`);
    expect(del).toHaveLength(0);
  });

  it('owners can delete their legacy and new objects', async () => {
    const del = await as(A, `DELETE FROM storage.objects WHERE name IN ('${CA}/legacy-a.pdf', '${A}/new-layout.pdf') RETURNING name`);
    expect(del).toHaveLength(2);
  });

  it('inserts are only allowed under the caller\'s own user-id prefix', async () => {
    await expect(as(A, `INSERT INTO storage.objects (bucket_id, name) VALUES ('contact-attachments', '${CA}/legacy-style-upload.pdf')`)).rejects.toThrow();
    await as(A, `INSERT INTO storage.objects (bucket_id, name) VALUES ('contact-attachments', '${A}/ok.pdf')`);
  });
});
