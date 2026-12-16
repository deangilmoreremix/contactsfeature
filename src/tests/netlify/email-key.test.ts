// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

const USER = 'user-1';
const RESEND_KEY = 're_test_abcdefghijklmnopqrstuvwx';
const SENDGRID_KEY = 'SG.abcdefghijklmnopqrstuvwxyz.0123456789ABCDEFG';

type Row = Record<string, unknown>;
const db: Record<string, Row | null> = {};
const writes: Array<{ table: string; op: string; row?: Row }> = [];

const service = {
  auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
  from: (table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: db[table] ?? null, error: null }) }) }),
    upsert: async (row: Row) => {
      writes.push({ table, op: 'upsert', row });
      db[table] = { ...(db[table] ?? {}), ...row };
      return { error: null };
    },
    update: (row: Row) => ({
      eq: async () => {
        writes.push({ table, op: 'update', row });
        if (db[table]) db[table] = { ...db[table], ...row };
        return { error: null };
      },
    }),
    delete: () => ({
      eq: async () => {
        writes.push({ table, op: 'delete' });
        db[table] = null;
        return { error: null };
      },
    }),
  }),
};

const authed = (body: unknown) => ({
  httpMethod: 'POST',
  headers: { authorization: 'Bearer token' },
  body: JSON.stringify(body),
});

const resp = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(() => {
  process.env['KEY_ENCRYPTION_SECRET'] = Buffer.alloc(32, 9).toString('base64');
  process.env['SUPABASE_URL'] = 'http://127.0.0.1:1';
  process.env['SUPABASE_ANON_KEY'] = 'anon';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service';
  const supaPath = fnPath('_supabaseClient.js');
  require(supaPath);
  require.cache[supaPath]!.exports = { supabase: service, getUserClient: () => service };
});

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  writes.length = 0;
  require(fnPath('email-key.js'))._resetRateLimit();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const save = (extra: Record<string, unknown> = {}) =>
  require(fnPath('email-key.js')).handler(
    authed({ action: 'save', provider: 'resend', apiKey: RESEND_KEY, fromEmail: 'me@mydomain.example', fromName: 'Me', ...extra })
  );

describe('email-key', () => {
  it('requires a signed-in user', async () => {
    const res = await require(fnPath('email-key.js')).handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    expect(res.statusCode).toBe(401);
  });

  it('reports not connected before anything is saved', async () => {
    const res = await require(fnPath('email-key.js')).handler(authed({ action: 'status' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ connected: false, provider: null, providers: ['resend', 'sendgrid'] });
  });

  it('rejects an unknown provider, a malformed key, and a bad from address without calling the provider', async () => {
    expect((await save({ provider: 'mailgun' })).statusCode).toBe(400);
    expect((await save({ apiKey: 'sk-not-a-resend-key-xxxxxxxxxxxx' })).statusCode).toBe(400);
    expect((await save({ provider: 'sendgrid', apiKey: RESEND_KEY })).statusCode).toBe(400);
    expect((await save({ fromEmail: 'not-an-email' })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('saves a verified Resend key encrypted, and never returns or logs it', async () => {
    fetchMock.mockResolvedValueOnce(resp(200, { data: [] }));
    const res = await save();
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body).toMatchObject({ connected: true, provider: 'resend', fromEmail: 'me@mydomain.example', fromName: 'Me', last4: RESEND_KEY.slice(-4) });
    expect(res.body).not.toContain(RESEND_KEY);

    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.resend.com/domains');
    const stored = db['user_email_keys']!['ciphertext'] as string;
    expect(stored).toMatch(/^v1\./);
    expect(stored).not.toContain(RESEND_KEY);
    const { decryptEmailKey } = require(fnPath('_emailProvider.js'));
    expect(decryptEmailKey(stored, USER)).toBe(RESEND_KEY);
  });

  it('accepts a Resend sending-only key (it cannot list domains)', async () => {
    fetchMock.mockResolvedValueOnce(resp(401, { name: 'restricted_api_key', message: 'restricted' }));
    expect((await save()).statusCode).toBe(200);
  });

  it('rejects a Resend key the provider refuses', async () => {
    fetchMock.mockResolvedValueOnce(resp(401, { name: 'invalid_api_key', message: 'invalid' }));
    const res = await save();
    expect(res.statusCode).toBe(400);
    expect(writes).toEqual([]);
  });

  it('verifies a SendGrid key has the Mail Send permission', async () => {
    fetchMock.mockResolvedValueOnce(resp(200, { scopes: ['alerts.read'] }));
    const denied = await save({ provider: 'sendgrid', apiKey: SENDGRID_KEY });
    expect(denied.statusCode).toBe(400);
    expect(JSON.parse(denied.body).error).toContain('Mail Send');

    fetchMock.mockResolvedValueOnce(resp(200, { scopes: ['mail.send', 'alerts.read'] }));
    const ok = await save({ provider: 'sendgrid', apiKey: SENDGRID_KEY });
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ connected: true, provider: 'sendgrid' });
  });

  it('turns an unreachable provider into a retryable error', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    const res = await save();
    expect(res.statusCode).toBe(502);
    expect(writes).toEqual([]);
  });

  it('changes the sender without needing the key again, and refuses when nothing is connected', async () => {
    const { handler } = require(fnPath('email-key.js'));
    expect((await handler(authed({ action: 'update_sender', fromEmail: 'a@b.example' }))).statusCode).toBe(400);

    fetchMock.mockResolvedValueOnce(resp(200, { data: [] }));
    await save();
    const res = await handler(authed({ action: 'update_sender', fromEmail: 'sales@mydomain.example', fromName: 'Sales' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ fromEmail: 'sales@mydomain.example', fromName: 'Sales' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('strips header-breaking characters from the from name', async () => {
    fetchMock.mockResolvedValueOnce(resp(200, { data: [] }));
    const res = await save({ fromName: 'Evil\r\nBcc: x@y.z <script>' });
    expect(JSON.parse(res.body).fromName).not.toMatch(/[\r\n<>]/);
  });

  it('removes the connection', async () => {
    fetchMock.mockResolvedValueOnce(resp(200, { data: [] }));
    await save();
    const res = await require(fnPath('email-key.js')).handler(authed({ action: 'remove' }));
    expect(JSON.parse(res.body)).toMatchObject({ connected: false });
    expect(db['user_email_keys']).toBeNull();
  });

  it('rate limits repeated saves', async () => {
    fetchMock.mockResolvedValue(resp(200, { data: [] }));
    for (let i = 0; i < 10; i++) expect((await save()).statusCode).toBe(200);
    expect((await save()).statusCode).toBe(429);
  });
});
