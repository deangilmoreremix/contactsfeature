// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

type Row = Record<string, any>;
let queue: Row[] = [];
const keys: Record<string, Row> = {};
const settings: Record<string, Row> = {};
const updates: Array<{ id: unknown; row: Row }> = [];
const SECRET = 'queue-secret-0123456789-abcdef';

/** Chainable stand-in for the service-role client: emails queue reads, per-user key reads, updates. */
const service = {
  auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
  from: (table: string) => {
    let owner: string | undefined;
    const b: any = {
      select: () => b,
      or: () => b,
      lt: () => b,
      order: () => b,
      limit: () => b,
      eq: (col: string, val: string) => {
        if (col === 'user_id') owner = val;
        return b;
      },
      maybeSingle: async () => {
        if (table === 'user_email_keys') return { data: owner ? keys[owner] ?? null : null, error: null };
        if (table === 'user_email_settings') return { data: owner ? settings[owner] ?? null : null, error: null };
        return { data: null, error: null };
      },
      then: (resolve: (v: unknown) => unknown) =>
        resolve({ data: queue.filter((q) => !owner || q['user_id'] === owner), error: null }),
      update: (row: Row) => ({
        eq: async (_col: string, id: unknown) => {
          updates.push({ id, row });
          return { error: null };
        },
      }),
      insert: async () => ({ error: null }),
    };
    return b;
  },
};

const connect = (userId: string, provider: 'resend' | 'sendgrid', key: string, from: string) => {
  const { encryptEmailKey } = require(fnPath('_emailProvider.js'));
  keys[userId] = { ciphertext: encryptEmailKey(key, userId) };
  settings[userId] = { provider, from_email: from, from_name: '' };
};

const mail = (id: string, userId: string | null, extra: Row = {}): Row => ({
  id,
  user_id: userId,
  contact_id: 'c1',
  to_email: `${id}@lead.example`,
  subject: 'Hello',
  body_html: '<p>Hi</p>',
  send_attempts: 0,
  ...extra,
});

const ok = (body: unknown = { id: 'm-1' }) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'x-message-id': 'sg-1' } });
const fail = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(() => {
  process.env['KEY_ENCRYPTION_SECRET'] = Buffer.alloc(32, 5).toString('base64');
  process.env['SUPABASE_URL'] = 'http://127.0.0.1:1';
  process.env['SUPABASE_ANON_KEY'] = 'anon';
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'service';
  const supaPath = fnPath('_supabaseClient.js');
  require(supaPath);
  require.cache[supaPath]!.exports = { supabase: service, getUserClient: () => service };
});

beforeEach(() => {
  queue = [];
  for (const k of Object.keys(keys)) delete keys[k];
  for (const k of Object.keys(settings)) delete settings[k];
  updates.length = 0;
  delete process.env['EMAIL_QUEUE_SECRET'];
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const userCall = () =>
  require(fnPath('process-email-queue.js')).handler({ httpMethod: 'POST', headers: { authorization: 'Bearer t' }, body: '{}' });
const schedulerCall = (secret = SECRET) =>
  require(fnPath('process-email-queue.js')).handler({ httpMethod: 'POST', headers: { 'x-queue-secret': secret }, body: '{}' });

describe('process-email-queue (BYOK)', () => {
  it('answers 428 and leaves the queue untouched when the user has not connected email', async () => {
    queue = [mail('e1', 'user-1')];
    const res = await userCall();
    expect(res.statusCode).toBe(428);
    expect(JSON.parse(res.body).code).toBe('email_key_required');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it("sends only the caller's own queued mail, through their own provider and sender", async () => {
    connect('user-1', 'resend', 're_user1_key_abcdefghijklmnop', 'one@mydomain.example');
    queue = [mail('e1', 'user-1'), mail('e2', 'user-2')];
    fetchMock.mockResolvedValue(ok());
    const res = await userCall();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ sent: 1, failed: 0, total: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].headers.Authorization).toBe('Bearer re_user1_key_abcdefghijklmnop');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).from).toBe('one@mydomain.example');
    expect(updates.find((u) => u.row['status'] === 'sent')).toMatchObject({ id: 'e1', row: { from_email: 'one@mydomain.example', message_id: 'm-1' } });
  });

  it('a request with the wrong scheduler secret is treated as an ordinary (unauthenticated) call', async () => {
    process.env['EMAIL_QUEUE_SECRET'] = SECRET;
    const res = await require(fnPath('process-email-queue.js')).handler({ httpMethod: 'POST', headers: { 'x-queue-secret': 'wrong' }, body: '{}' });
    expect(res.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores the scheduler header when no secret is configured', async () => {
    const res = await require(fnPath('process-email-queue.js')).handler({ httpMethod: 'POST', headers: { 'x-queue-secret': 'anything' }, body: '{}' });
    expect(res.statusCode).toBe(401);
  });

  it("scheduler run sends each owner's mail with that owner's own key, and fails owners who never connected", async () => {
    process.env['EMAIL_QUEUE_SECRET'] = SECRET;
    connect('user-1', 'resend', 're_user1_key_abcdefghijklmnop', 'one@a.example');
    connect('user-2', 'sendgrid', 'SG.user2key.abcdefghijklmnopqrstuvwxyz', 'two@b.example');
    queue = [mail('e1', 'user-1'), mail('e2', 'user-2'), mail('e3', 'user-3'), mail('e4', null)];
    fetchMock.mockResolvedValue(ok());
    const res = await schedulerCall();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ sent: 2, failed: 2, total: 4 });

    const auths = fetchMock.mock.calls.map((c) => [c[0], c[1].headers.Authorization]);
    expect(auths).toContainEqual(['https://api.resend.com/emails', 'Bearer re_user1_key_abcdefghijklmnop']);
    expect(auths).toContainEqual(['https://api.sendgrid.com/v3/mail/send', 'Bearer SG.user2key.abcdefghijklmnopqrstuvwxyz']);
    const failed = updates.filter((u) => u.row['status'] === 'failed');
    expect(failed.map((u) => u.id).sort()).toEqual(['e3', 'e4']);
    expect(failed[0]!.row['error_message']).toContain('Connect your email');
  });

  it('marks a mail failed for good when the provider rejects the key, and leaves transient errors queued', async () => {
    connect('user-1', 'resend', 're_user1_key_abcdefghijklmnop', 'one@a.example');
    queue = [mail('e1', 'user-1')];
    fetchMock.mockResolvedValueOnce(fail(401, { message: 'API key is invalid' }));
    await userCall();
    expect(updates.filter((u) => u.id === 'e1').pop()!.row['status']).toBe('failed');

    updates.length = 0;
    fetchMock.mockResolvedValueOnce(fail(500, { message: 'oops' }));
    await userCall();
    expect(updates.filter((u) => u.id === 'e1').pop()!.row['status']).toBe('queued');
  });
});
