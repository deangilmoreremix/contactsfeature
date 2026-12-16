// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

const USER = 'user-1';
const GOOD_KEY = 'sk-test-abcdefghijklmnopqrstuvwxyz0123';

type Row = Record<string, unknown>;
const db: Record<string, Row | null> = {};
const writes: Array<{ table: string; op: string; row?: Row }> = [];

/** Service-role stand-in covering select/maybeSingle, upsert, update and delete. */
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
  require(fnPath('ai-key.js'))._resetRateLimit();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const saveKey = () => {
  const { encryptKey } = require(fnPath('_userKey.js'));
  db['user_ai_keys'] = { ciphertext: encryptKey(GOOD_KEY, USER) };
};

describe('ai-key', () => {
  it('requires a signed-in user', async () => {
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler({ httpMethod: 'POST', headers: {}, body: '{"action":"status"}' });
    expect(res.statusCode).toBe(401);
  });

  it('status reports no key by default', async () => {
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler(authed({ action: 'status' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ hasKey: false, last4: null });
  });

  it('rejects text that is not shaped like an OpenAI key, without calling OpenAI', async () => {
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler(authed({ action: 'save', apiKey: 'hello' }));
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a key OpenAI refuses and stores nothing', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler(authed({ action: 'save', apiKey: GOOD_KEY }));
    expect(res.statusCode).toBe(400);
    expect(writes).toHaveLength(0);
    expect(res.body).not.toContain(GOOD_KEY);
  });

  it('saves an encrypted key, verifies with OpenAI, and never returns the key', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler(authed({ action: 'save', apiKey: GOOD_KEY, model: 'gpt-5.2-pro' }));
    expect(res.statusCode).toBe(200);
    const out = JSON.parse(res.body);
    expect(out).toMatchObject({ hasKey: true, last4: GOOD_KEY.slice(-4), model: 'gpt-5.2-pro' });
    expect(res.body).not.toContain(GOOD_KEY);

    const keyWrite = writes.find((w) => w.table === 'user_ai_keys');
    expect(String(keyWrite?.row?.['ciphertext'])).toMatch(/^v1\./);
    expect(JSON.stringify(writes)).not.toContain(GOOD_KEY);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/models');
  });

  it('rejects an unsupported model', async () => {
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler(authed({ action: 'set_model', model: 'gpt-4o' }));
    expect(res.statusCode).toBe(400);
  });

  it('removes the key', async () => {
    saveKey();
    db['user_ai_settings'] = { key_last4: '0123' };
    const { handler } = require(fnPath('ai-key.js'));
    const res = await handler(authed({ action: 'remove' }));
    expect(JSON.parse(res.body).hasKey).toBe(false);
    expect(writes.some((w) => w.table === 'user_ai_keys' && w.op === 'delete')).toBe(true);
  });

  it('rate limits repeated save attempts', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    const { handler } = require(fnPath('ai-key.js'));
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await handler(authed({ action: 'save', apiKey: GOOD_KEY }))).statusCode;
    expect(last).toBe(429);
  });
});

describe('AI functions with a user key (withAiAuth)', () => {
  it('returns 428 ai_key_required before doing anything when the user has no key', async () => {
    const { handler } = require(fnPath('openai-contact-analysis.js'));
    const res = await handler(authed({ contact: { name: 'Ada' } }));
    expect(res.statusCode).toBe(428);
    expect(JSON.parse(res.body).code).toBe('ai_key_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calls OpenAI with the caller's own key and preferred model", async () => {
    saveKey();
    db['user_ai_settings'] = { preferred_model: 'gpt-5.2-pro' };
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        output: [{ type: 'message', content: [{ type: 'output_text', text: '{"insights":[]}' }] }],
      }),
      text: async () => '',
    });
    const { handler } = require(fnPath('ai-proxy.js'));
    const res = await handler(authed({ api: 'responses', payload: { input: 'hi' } }));
    expect(res.statusCode).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init?.headers.Authorization).toBe(`Bearer ${GOOD_KEY}`);
    expect(JSON.parse(init?.body).model).toBe('gpt-5.2-pro');
  });

  it('turns an OpenAI 401 into a 428 so the user is asked to fix their key', async () => {
    saveKey();
    fetchMock.mockResolvedValue({ ok: false, status: 401, text: async () => 'Incorrect API key provided: sk-test***' });
    const { handler } = require(fnPath('ai-proxy.js'));
    const res = await handler(authed({ api: 'responses', payload: { input: 'hi' } }));
    expect(res.statusCode).toBe(428);
    expect(JSON.parse(res.body).code).toBe('ai_key_required');
    expect(res.body).not.toContain('sk-test');
  });

  it('never reads a platform OPENAI_API_KEY', async () => {
    saveKey();
    process.env['OPENAI_API_KEY'] = 'platform-key-should-not-be-used';
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) });
    const { handler } = require(fnPath('ai-proxy.js'));
    await handler(authed({ api: 'chat', payload: { messages: [] } }));
    delete process.env['OPENAI_API_KEY'];
    expect(fetchMock.mock.calls[0]?.[1].headers.Authorization).toBe(`Bearer ${GOOD_KEY}`);
  });
});
