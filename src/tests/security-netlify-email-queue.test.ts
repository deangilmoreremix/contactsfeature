import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { loadCjs, makeMemDb, supabaseStubs, post, parse, okJson, stubFetch, U1, U2 } from './security-netlify-helpers';

const seed = () => ({
  contacts: [
    { id: 'c-ok', user_id: U1, email: 'Buyer@Example.com', name: 'Buyer' },
    { id: 'c-victim', user_id: U1, email: 'real.contact@example.com', name: 'Real' },
  ],
  emails: [
    // legitimate row (case-insensitive match with the contact's address)
    { id: 'e-ok', contact_id: 'c-ok', user_id: U1, to_email: 'buyer@example.com', subject: 'Hello\r\nBcc: x@evil.test', body_html: '<p>hi</p>', body_text: 'hi', status: 'queued', send_attempts: 0, created_at: '2026-01-01' },
    // forged row: queued through PostgREST with an arbitrary recipient
    { id: 'e-phish', contact_id: 'c-victim', user_id: U1, to_email: 'ceo@bank.example', subject: 'Verify your account', body_html: '<a href=x>login</a>', body_text: 'login', status: 'queued', send_attempts: 0, created_at: '2026-01-02' },
  ],
  agent_logs: [],
});

describe('process-email-queue security', () => {
  beforeEach(() => {
    process.env['RESEND_API_KEY'] = 're_test';
    delete process.env['SENDGRID_API_KEY'];
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env['RESEND_API_KEY']; });

  const load = (db: any) => loadCjs('process-email-queue.js', supabaseStubs(db)).handler;

  it('never sends a row whose to_email differs from the contact email: marked failed, no provider call for it', async () => {
    const db = makeMemDb(seed() as any);
    const fetchMock = stubFetch(() => okJson({ id: 'resend_1' }));
    const res = await post(load(db), U1, {});
    expect(res.statusCode).toBe(200);

    const recipients = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).to[0]);
    expect(recipients).toEqual(['Buyer@Example.com']); // sent to the CONTACT's address only
    expect(recipients).not.toContain('ceo@bank.example');

    const phish = db.tables['emails'].find((e) => e['id'] === 'e-phish')!;
    expect(phish['status']).toBe('failed');
    expect(phish['error_message']).toBe('recipient mismatch');
    expect(db.tables['emails'].find((e) => e['id'] === 'e-ok')!['status']).toBe('sent');
  });

  it('sends an Idempotency-Key per email and strips line breaks from the subject', async () => {
    const db = makeMemDb(seed() as any);
    const fetchMock = stubFetch(() => okJson({ id: 'resend_1' }));
    await post(load(db), U1, {});
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers['Idempotency-Key']).toBe('smartcrm-email-e-ok');
    expect(JSON.parse(init.body).subject).not.toMatch(/[\r\n]/);
  });

  it('two concurrent runs claim a row atomically: exactly one provider call', async () => {
    const tables = seed() as any;
    tables.emails = [tables.emails[0]];
    const db = makeMemDb(tables);
    const fetchMock = stubFetch(async () => { await new Promise((r) => setTimeout(r, 10)); return okJson({ id: 'resend_1' }); });
    const handler = load(db);
    const [a, b] = await Promise.all([post(handler, U1, {}), post(handler, U1, {})]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const email = db.tables['emails'][0];
    expect(email['status']).toBe('sent');
    expect(email['send_attempts']).toBe(1);
  });

  it('reverts a claimed row to queued when the provider fails (and fails it after the last attempt)', async () => {
    const tables = seed() as any;
    tables.emails = [{ ...tables.emails[0], send_attempts: 0 }];
    const db = makeMemDb(tables);
    stubFetch(() => ({ ok: false, status: 500, text: async () => 'boom', json: async () => ({}) }));
    await post(load(db), U1, {});
    expect(db.tables['emails'][0]['status']).toBe('queued');
    expect(db.tables['emails'][0]['send_attempts']).toBe(1);

    db.tables['emails'][0]['send_attempts'] = 2;
    await post(load(db), U1, {});
    expect(db.tables['emails'][0]['status']).toBe('failed');
  });

  it("only processes the caller's own queue", async () => {
    const db = makeMemDb(seed() as any);
    const fetchMock = stubFetch(() => okJson({ id: 'x' }));
    const res = parse(await post(load(db), U2, {}));
    expect(res.processed).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('email write restrictions migration', () => {
  const sql = readFileSync(resolve(__dirname, '../../supabase/migrations/20260405000000_email_write_restrictions_and_quota_fn.sql'), 'utf8');

  it('end users can only insert/update drafts addressed to their own contact', () => {
    expect(sql).toMatch(/CREATE POLICY "Users can insert own draft emails"[\s\S]*?emails\.status = 'draft'[\s\S]*?lower\(emails\.to_email\) = lower\(c\.email\)/);
    expect(sql).toMatch(/CREATE POLICY "Users can update own draft emails"[\s\S]*?USING[\s\S]*?status = 'draft'[\s\S]*?WITH CHECK[\s\S]*?status = 'draft'/);
    expect(sql).not.toMatch(/WITH CHECK\s*\(\s*true\s*\)/i);
  });

  it('defines the quota table and an atomic, service-role-only function', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.ai_usage_quota[\s\S]*PRIMARY KEY \(user_id, day\)/);
    expect(sql).toMatch(/consume_ai_quota_for\(p_user uuid, p_limit int\)[\s\S]*SECURITY DEFINER/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.consume_ai_quota_for\(uuid, int\) TO service_role/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.consume_ai_quota_for\(uuid, int\) FROM anon, authenticated/);
  });
});
