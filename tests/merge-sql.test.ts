// @vitest-environment node
// Runs the real migration against an in-process Postgres (PGlite).
import { describe, it, expect, beforeAll, vi } from 'vitest';

// PGlite boot is slow when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const migration = readFileSync(resolve(__dirname, '../supabase/migrations/20260401000400_contact_merge_and_duplicates.sql'), 'utf8');
const U = '00000000-0000-0000-0000-0000000000aa';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${U}'::uuid $$;
    CREATE ROLE authenticated;
    -- 002-style contacts table (unquoted camelCase => lowercase columns)
    CREATE TABLE contacts (
      id uuid PRIMARY KEY, firstName text, lastName text, name text, email text UNIQUE, phone text,
      title text, company text, tags text[], sources text[], notes text, isFavorite boolean DEFAULT false,
      socialProfiles jsonb DEFAULT '{}', customFields jsonb DEFAULT '{}', aiScore int, user_id uuid,
      position double precision, createdAt timestamptz DEFAULT now(),
      additional_emails jsonb NOT NULL DEFAULT '[]', additional_phones jsonb NOT NULL DEFAULT '[]', links jsonb NOT NULL DEFAULT '[]'
    );
    -- autopilot_state / agent_threads reference the contact through lead_id (not contact_id)
    CREATE TABLE autopilot_state (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, lead_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      agent_type text NOT NULL DEFAULT 'sdr_autopilot', status text DEFAULT 'active', UNIQUE (lead_id, agent_type));
    CREATE TABLE contact_timeline (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE,
      user_id uuid, activity_type text, description text, metadata jsonb, user_name text);
    CREATE TABLE custom_field_values (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE,
      field_id uuid, value jsonb, UNIQUE (contact_id, field_id));
    -- child tables NOT in the explicit list: discovered through their foreign key to contacts(id)
    CREATE TABLE tasks (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE, title text);
    CREATE TABLE notes (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE, body text);
    CREATE TABLE odd_child (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, owner_contact uuid REFERENCES contacts(id) ON DELETE CASCADE, label text);
    CREATE TABLE keep_on_delete (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL);
    CREATE TABLE deals (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, contact_id uuid REFERENCES contacts(id) ON DELETE CASCADE, stage text);
  `);
  await db.exec(migration);
});

const seed = async () => {
  await db.exec(`TRUNCATE contacts CASCADE;`);
  await db.exec(`
    INSERT INTO contacts (id, firstName, lastName, name, email, phone, company, title, tags, sources, notes, isFavorite, socialProfiles, aiScore, user_id) VALUES
    ('${id(1)}','Ada','Lovelace','Ada Lovelace','ada@acme.com','+1 555-123-4567','', '', '{vip}','{web}','Met at expo',false,'{"linkedin":"li-a"}',80,'${U}'),
    ('${id(2)}','Ada','L','Ada L','ADA@other.com','5551234567','Acme','CTO','{saas,vip}','{import}','Intro call',true,'{"linkedin":"li-b","twitter":"tw-b"}',40,'${U}'),
    ('${id(3)}','Bob','Stone','Bob Stone','bob@x.com','','Globex','','{}','{}','',false,'{}',null,'${U}'),
    ('${id(4)}','Ada','Lovelace','Ada Lovelace','a.lovelace@acme.com','','Acme','','{}','{}','',false,'{}',null,'${U}'),
    ('${id(5)}','Bob','Stone','Bob Stone','bob.s@x.org','','globex ','','{}','{}','',false,'{}',null,'${U}');
    INSERT INTO custom_field_values (contact_id, field_id, value) VALUES
      ('${id(1)}','${id(900)}','"w"'), ('${id(2)}','${id(900)}','"l-dup"'), ('${id(2)}','${id(901)}','"l-new"');
    INSERT INTO contact_timeline (contact_id, user_id, activity_type, description) VALUES ('${id(2)}','${U}','note_added','loser note');
    INSERT INTO deals (contact_id, stage) VALUES ('${id(2)}','lead');
  `);
};

describe('find_contact_duplicates', () => {
  it('finds phone/email/name+company duplicates and not unrelated contacts', async () => {
    await seed();
    const r = await db.query<{ reason: string; contact_ids: string[] }>(`SELECT reason, contact_ids FROM find_contact_duplicates() ORDER BY reason`);
    const kinds = r.rows.map((x) => x.reason);
    expect(kinds).toContain('phone');
    expect(kinds).toContain('name_company');
    const phone = r.rows.find((x) => x.reason === 'phone')!;
    expect([...phone.contact_ids].sort()).toEqual([id(1), id(2)]);
    const nc = r.rows.find((x) => x.reason === 'name_company')!;
    expect([...nc.contact_ids].sort()).toEqual([id(3), id(5)]);
    expect(phone.contact_ids.includes(id(3))).toBe(false);
  });

  it('can be limited to groups containing given contacts', async () => {
    await seed();
    const inGroup = await db.query<any>(`SELECT contact_ids FROM find_contact_duplicates(ARRAY['${id(3)}']::uuid[])`);
    expect(inGroup.rows).toHaveLength(1);
    expect([...inGroup.rows[0].contact_ids].sort()).toEqual([id(3), id(5)]);
    await db.exec(`INSERT INTO contacts (id, name, email, user_id) VALUES ('${id(6)}', 'Zed Unique', 'zed@z.com', '${U}')`);
    const unique = await db.query(`SELECT * FROM find_contact_duplicates(ARRAY['${id(6)}']::uuid[])`);
    expect(unique.rows).toHaveLength(0);
  });
});

describe('merge_contacts: overrides', () => {
  it('maps camelCase override keys (firstName, lastName, aiScore) to the table\'s lowercase columns', async () => {
    await seed();
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[], '{"lastName": "${id(2)}", "aiScore": "${id(2)}"}'::jsonb)`);
    const w = (await db.query<any>(`SELECT lastname, aiscore FROM contacts WHERE id = '${id(1)}'`)).rows[0];
    expect(w).toEqual({ lastname: 'L', aiscore: 40 });
  });

  it('applies a chosen primary email/phone BEFORE building the extras: the previous primary becomes an extra, the new primary is not duplicated', async () => {
    await seed();
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[], '{"email": "${id(2)}", "phone": "${id(2)}"}'::jsonb)`);
    const w = (await db.query<any>(`SELECT email, phone, additional_emails, additional_phones FROM contacts WHERE id = '${id(1)}'`)).rows[0];
    expect(w.email).toBe('ADA@other.com');
    expect(w.additional_emails.map((e: any) => e.value)).toEqual(['ada@acme.com']);
    expect(w.phone).toBe('5551234567');
    expect(w.additional_phones.map((e: any) => e.value)).toEqual(['+1 555-123-4567']);
  });

  it('an override of a composite field itself still wins over the union', async () => {
    await seed();
    await db.exec(`UPDATE contacts SET links = '[{"label":"Website","url":"https://winner.dev"}]' WHERE id = '${id(1)}'; UPDATE contacts SET links = '[{"label":"Website","url":"https://loser.dev"}]' WHERE id = '${id(2)}';`);
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[], '{"links": "${id(2)}"}'::jsonb)`);
    const w = (await db.query<any>(`SELECT links FROM contacts WHERE id = '${id(1)}'`)).rows[0];
    expect(w.links.map((l: any) => l.url)).toEqual(['https://loser.dev']);
  });
});

describe('merge_contacts: child tables found through foreign keys', () => {
  it('re-points tasks, notes and a differently-named FK column instead of cascading them away', async () => {
    await seed();
    await db.exec(`
      INSERT INTO tasks (contact_id, title) VALUES ('${id(2)}', 'call back'), ('${id(1)}', 'send deck');
      INSERT INTO notes (contact_id, body) VALUES ('${id(2)}', 'likes demos');
      INSERT INTO odd_child (owner_contact, label) VALUES ('${id(2)}', 'x');
      INSERT INTO keep_on_delete (contact_id) VALUES ('${id(2)}');
    `);
    const r = await db.query<{ r: any }>(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[]) AS r`);
    expect((await db.query(`SELECT title FROM tasks WHERE contact_id = '${id(1)}' ORDER BY title`)).rows).toEqual([{ title: 'call back' }, { title: 'send deck' }]);
    expect((await db.query(`SELECT body FROM notes WHERE contact_id = '${id(1)}'`)).rows).toEqual([{ body: 'likes demos' }]);
    expect((await db.query(`SELECT label FROM odd_child WHERE owner_contact = '${id(1)}'`)).rows).toEqual([{ label: 'x' }]);
    // ON DELETE SET NULL tables are not touched by discovery
    expect((await db.query(`SELECT contact_id FROM keep_on_delete`)).rows).toEqual([{ contact_id: null }]);
    expect(r.rows[0]!.r.repointed).toMatchObject({ tasks: 1, notes: 1, odd_child: 1 });
  });
});

describe('merge_contacts: composite fields and lead_id tables', () => {
  it('unions extra emails/phones/links across records and keeps merged-away primaries as extras', async () => {
    await seed();
    await db.exec(`
      UPDATE contacts SET additional_emails = '[{"label":"Work","value":"ada@work.io"}]', additional_phones = '[{"label":"Mobile","value":"+1 555 000 1111"}]',
        links = '[{"label":"Website","url":"https://ada.dev"}]' WHERE id = '${id(1)}';
      UPDATE contacts SET additional_emails = '[{"label":"Home","value":"ADA@home.io"},{"label":"Dup","value":"ada@work.io"}]',
        additional_phones = '[{"label":"Home","value":"+1 (555) 000-1111"}]',
        links = '[{"label":"GitHub","url":"https://github.com/ada"},{"label":"Dup","url":"https://ada.dev/"}]' WHERE id = '${id(2)}';
    `);
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[])`);
    const w = (await db.query<any>(`SELECT * FROM contacts WHERE id = '${id(1)}'`)).rows[0];
    // winner's extras first, loser's added, case/duplicate-insensitive, loser primary (ADA@other.com) kept as an extra
    expect(w.additional_emails.map((e: any) => e.value)).toEqual(['ada@work.io', 'ada@home.io', 'ada@other.com']);
    expect(w.additional_emails[2].label).toBe('Other');
    // the same number in a different format is not duplicated; the loser's primary phone (other digits than the winner's) is kept as an extra
    expect(w.additional_phones.map((e: any) => e.value)).toEqual(['+1 555 000 1111', '5551234567']);
    expect(w.links.map((l: any) => l.url)).toEqual(['https://ada.dev', 'https://github.com/ada']);
  });

  it('re-points autopilot_state (lead_id) to the winner instead of cascading it away, dropping the loser row when the winner has one', async () => {
    await seed();
    await db.exec(`
      INSERT INTO autopilot_state (lead_id, agent_type, status) VALUES ('${id(2)}', 'sdr_autopilot', 'active'), ('${id(2)}', 'other', 'active'), ('${id(1)}', 'other', 'paused');
    `);
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[])`);
    const rows = (await db.query<any>(`SELECT lead_id, agent_type, status FROM autopilot_state ORDER BY agent_type`)).rows;
    // loser's sdr_autopilot moved to the winner; the loser's duplicate 'other' dropped (winner's paused row kept)
    expect(rows).toEqual([
      { lead_id: id(1), agent_type: 'other', status: 'paused' },
      { lead_id: id(1), agent_type: 'sdr_autopilot', status: 'active' },
    ]);
  });
});

describe('merge_contacts', () => {
  it('dry run returns the merged record and changes nothing', async () => {
    await seed();
    const r = await db.query<{ r: any }>(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[], '{}', true) AS r`);
    const m = r.rows[0]!.r.merged;
    expect(m.company).toBe('Acme');
    expect(m.tags).toEqual(['vip', 'saas']);
    expect((await db.query(`SELECT count(*)::int AS n FROM contacts`)).rows[0]).toEqual({ n: 5 });
  });

  it('merges, re-points related rows, resolves unique conflicts and audits', async () => {
    await seed();
    const r = await db.query<{ r: any }>(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}', '${id(4)}']::uuid[]) AS r`);
    const out = r.rows[0]!.r;
    expect(out.merged_count).toBe(2);

    const left = await db.query<any>(`SELECT * FROM contacts ORDER BY id`);
    expect(left.rows.map((x) => x.id)).toEqual([id(1), id(3), id(5)]);
    const w = left.rows[0];
    expect(w.company).toBe('Acme');
    expect(w.title).toBe('CTO');
    expect(w.email).toBe('ada@acme.com');
    expect(w.tags).toEqual(['vip', 'saas']);
    expect(w.sources).toEqual(['web', 'import']);
    expect(w.isfavorite).toBe(true);
    expect(w.notes).toBe('Met at expo\n\nIntro call');
    expect(w.socialprofiles).toEqual({ linkedin: 'li-a', twitter: 'tw-b' });
    expect(w.aiscore).toBe(80);

    // related rows moved; the duplicate custom field value was dropped, the new one kept
    expect((await db.query(`SELECT count(*)::int AS n FROM deals WHERE contact_id='${id(1)}'`)).rows[0]).toEqual({ n: 1 });
    const cfv = await db.query<any>(`SELECT field_id, value FROM custom_field_values WHERE contact_id='${id(1)}' ORDER BY field_id`);
    expect(cfv.rows).toEqual([{ field_id: id(900), value: 'w' }, { field_id: id(901), value: 'l-new' }]);
    const tl = await db.query<any>(`SELECT activity_type FROM contact_timeline WHERE contact_id='${id(1)}' ORDER BY activity_type`);
    expect(tl.rows.map((x) => x.activity_type)).toEqual(['merged', 'note_added']);
    const audit = await db.query<any>(`SELECT metadata FROM contact_timeline WHERE activity_type='merged'`);
    expect(audit.rows[0].metadata.merged_ids).toEqual([id(2), id(4)]);
    expect(audit.rows[0].metadata.snapshots).toHaveLength(2);
  });

  it('moves sequence enrollments to the winner (ON DELETE CASCADE would otherwise stop the outreach) and drops duplicates', async () => {
    await seed();
    await db.exec(`
      CREATE TABLE IF NOT EXISTS sequence_enrollments (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid, sequence_id uuid NOT NULL,
        contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'active');
      TRUNCATE sequence_enrollments;
      INSERT INTO sequence_enrollments (user_id, sequence_id, contact_id, status) VALUES
        ('${U}', '${id(800)}', '${id(2)}', 'active'),   -- loser only: must move to the winner
        ('${U}', '${id(801)}', '${id(2)}', 'active'),   -- loser and winner both in 801: loser's is dropped
        ('${U}', '${id(801)}', '${id(1)}', 'active');
    `);
    const r = await db.query<{ r: any }>(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[]) AS r`);
    expect(r.rows[0]!.r.repointed).toMatchObject({ sequence_enrollments: 1 });
    const rows = await db.query<any>(`SELECT sequence_id, contact_id FROM sequence_enrollments ORDER BY sequence_id`);
    expect(rows.rows).toEqual([
      { sequence_id: id(800), contact_id: id(1) },
      { sequence_id: id(801), contact_id: id(1) },
    ]);
  });

  it('drops a loser enrollment when the winner already has ANY enrollment in that sequence (e.g. completed), so no duplicate sends', async () => {
    await seed();
    await db.exec(`
      CREATE TABLE IF NOT EXISTS sequence_enrollments (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid, sequence_id uuid NOT NULL,
        contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, status text NOT NULL DEFAULT 'active');
      TRUNCATE sequence_enrollments;
      INSERT INTO sequence_enrollments (user_id, sequence_id, contact_id, status) VALUES
        ('${U}', '${id(810)}', '${id(1)}', 'completed'),  -- winner already finished sequence 810
        ('${U}', '${id(810)}', '${id(2)}', 'active'),     -- loser still active in 810: would re-send steps the winner got
        ('${U}', '${id(811)}', '${id(1)}', 'failed'),
        ('${U}', '${id(811)}', '${id(2)}', 'active'),
        ('${U}', '${id(812)}', '${id(2)}', 'active');     -- loser only: moves to the winner
    `);
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[])`);
    const rows = await db.query<any>(`SELECT sequence_id, contact_id, status FROM sequence_enrollments ORDER BY sequence_id`);
    expect(rows.rows).toEqual([
      { sequence_id: id(810), contact_id: id(1), status: 'completed' },
      { sequence_id: id(811), contact_id: id(1), status: 'failed' },
      { sequence_id: id(812), contact_id: id(1), status: 'active' },
    ]);
  });

  it('applies per-field overrides', async () => {
    await seed();
    await db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(2)}']::uuid[], '{"email":"${id(2)}","firstname":"${id(2)}"}')`);
    const w = (await db.query<any>(`SELECT email, firstname FROM contacts WHERE id='${id(1)}'`)).rows[0];
    expect(w.email).toBe('ADA@other.com');
  });

  it('validates input', async () => {
    await seed();
    await expect(db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(1)}']::uuid[])`)).rejects.toThrow(/itself/);
    await expect(db.query(`SELECT merge_contacts('${id(1)}', ARRAY[]::uuid[])`)).rejects.toThrow(/1 to 8/);
    await expect(db.query(`SELECT merge_contacts('${id(1)}', ARRAY['${id(77)}']::uuid[])`)).rejects.toThrow(/not found/);
  });
});
