// @vitest-environment node
// Runs the real `emails` policy section of the sequences migration in PGlite, on top of the OLDER contact-ownership policies
// (20260302011907) that production databases already have, and checks a user cannot write an email as another user.
import { describe, it, expect, beforeAll, vi } from 'vitest';
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const sql = readFileSync(resolve(__dirname, '../supabase/migrations/20260401001100_sequences_automation_webhooks.sql'), 'utf8');
const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const CA = '00000000-0000-0000-0000-0000000000c1'; // A's contact
const CB = '00000000-0000-0000-0000-0000000000c2'; // B's contact
let db: PGlite;

const start = sql.indexOf('-- emails: replace the USING (true) policy');
const emailsSection = sql.slice(start, sql.indexOf('\n\n', sql.indexOf('"emails_delete_own"') ) > 0 ? sql.indexOf('\n\n', sql.indexOf('"emails_delete_own"')) : undefined);
const statements = emailsSection.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE ROLE authenticated;
    CREATE TABLE contacts (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE emails (id serial PRIMARY KEY, contact_id uuid REFERENCES contacts(id), user_id uuid, status text DEFAULT 'queued', subject text);
    GRANT USAGE ON SCHEMA auth, public TO authenticated;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO authenticated;
    INSERT INTO contacts VALUES ('${CA}', '${A}'), ('${CB}', '${B}');
    ALTER TABLE emails ENABLE ROW LEVEL SECURITY;
    -- the older policies, exactly as 20260302011907 defines them (contact ownership only)
    CREATE POLICY "Users can select own emails" ON emails FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid()));
    CREATE POLICY "Users can insert own emails" ON emails FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid()));
    CREATE POLICY "Users can update own emails" ON emails FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid())) WITH CHECK (EXISTS (SELECT 1 FROM contacts c WHERE c.id = emails.contact_id AND c.user_id = auth.uid()));
  `);
  for (const st of statements) await db.exec(`${st};`);
});

const as = async (uid: string, q: string) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('test.uid', '${uid}', false);`);
  try { return (await db.query<any>(q)).rows; } finally { await db.exec('RESET ROLE;'); }
};

describe('emails write policies', () => {
  it('extracted the emails policy statements from the migration', () => {
    expect(statements.length).toBeGreaterThanOrEqual(9);
  });

  it('an email for own contact stamped with own user_id is allowed', async () => {
    const r = await as(A, `INSERT INTO emails (contact_id, user_id, subject) VALUES ('${CA}', '${A}', 'hi') RETURNING id`);
    expect(r).toHaveLength(1);
  });

  it('an email for own contact stamped with ANOTHER user\'s user_id is rejected (the P1 case)', async () => {
    await expect(as(A, `INSERT INTO emails (contact_id, user_id, subject) VALUES ('${CA}', '${B}', 'spoof')`)).rejects.toThrow();
  });

  it('an email stamped with own user_id but for ANOTHER user\'s contact is rejected', async () => {
    await expect(as(A, `INSERT INTO emails (contact_id, user_id, subject) VALUES ('${CB}', '${A}', 'x')`)).rejects.toThrow();
  });

  it('an existing email cannot be re-stamped to another user', async () => {
    await expect(as(A, `UPDATE emails SET user_id = '${B}' WHERE user_id = '${A}'`)).rejects.toThrow();
  });

  it('users only see their own emails', async () => {
    await db.exec(`INSERT INTO emails (contact_id, user_id, subject) VALUES ('${CB}', '${B}', 'b-mail')`);
    const mine = await as(A, `SELECT subject FROM emails ORDER BY subject`);
    expect(mine.map((r: any) => r.subject)).toEqual(['hi']);
  });
});
