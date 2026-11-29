// @vitest-environment node
/** A database built from the repo's own migration chain must allow UPDATE on contacts (it did not: `record "new" has no field "updated_at"`). */
import { describe, it, expect, vi } from 'vitest';
vi.setConfig({ testTimeout: 300000, hookTimeout: 300000 });
import { makeCleanDb, replayMigrations } from './helpers/migrationRehearsal';

describe('contacts updated-at triggers', () => {
  it('UPDATE works and bumps updatedat on the chain-built contacts table', async () => {
    const db = await makeCleanDb();
    expect((await replayMigrations(db)).filter((r) => !r.ok)).toEqual([]);
    const A = '00000000-0000-0000-0000-0000000000a1';
    const U = '00000000-0000-0000-0000-0000000000aa';
    await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${U}', 'u@x.io');
      INSERT INTO contacts (id, firstname, lastname, name, email, title, company, user_id, updatedat) VALUES ('${A}','A','B','A B','a@x.io','t','c','${U}', '2020-01-01');`);
    await db.exec(`UPDATE contacts SET name = 'changed' WHERE id = '${A}'`);
    const r = await db.query<{ name: string; bumped: boolean }>(`SELECT name, updatedat > '2021-01-01' AS bumped FROM contacts WHERE id = '${A}'`);
    expect(r.rows[0]).toEqual({ name: 'changed', bumped: true });
  });

  it('snake_case tables with updated_at (the shared project shape) keep working', async () => {
    const db = await makeCleanDb();
    await replayMigrations(db);
    await db.exec(`CREATE TABLE snake (id int PRIMARY KEY, v text, updated_at timestamptz DEFAULT '2020-01-01');
      CREATE TRIGGER t BEFORE UPDATE ON snake FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
      INSERT INTO snake VALUES (1, 'a'); UPDATE snake SET v = 'b';`);
    expect((await db.query<{ ok: boolean }>(`SELECT updated_at > '2021-01-01' AS ok FROM snake`)).rows[0]).toEqual({ ok: true });
  });

  it('a table with neither column is left alone instead of failing', async () => {
    const db = await makeCleanDb();
    await replayMigrations(db);
    await db.exec(`CREATE TABLE plain (id int PRIMARY KEY, v text);
      CREATE TRIGGER t BEFORE UPDATE ON plain FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
      INSERT INTO plain VALUES (1, 'a'); UPDATE plain SET v = 'b';`);
    expect((await db.query<{ v: string }>(`SELECT v FROM plain`)).rows[0]).toEqual({ v: 'b' });
  });
});
