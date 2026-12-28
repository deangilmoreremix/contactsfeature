// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fnPath = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

const USER = 'user-1';
const GOOD_KEY = 'sk-test-abcdefghijklmnopqrstuvwxyz0123';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

type Row = Record<string, unknown>;
const db: Record<string, Row | null> = {};

const service = {
  auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
  from: (table: string) => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: db[table] ?? null, error: null }) }) }),
  }),
};

const authed = (body: unknown) => ({
  httpMethod: 'POST',
  headers: { authorization: 'Bearer token' },
  body: JSON.stringify(body),
});

const imgResponse = (status = 200) =>
  new Response(JSON.stringify(status === 200 ? { data: [{ b64_json: 'AAAA' }] } : { error: 'x' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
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

describe('openai-image', () => {
  it('requires a signed-in user', async () => {
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
    expect(res.statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 428 ai_key_required when the user has no key', async () => {
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'a red car' }));
    expect(res.statusCode).toBe(428);
    expect(JSON.parse(res.body).code).toBe('ai_key_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a missing prompt', async () => {
    saveKey();
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({}));
    expect(res.statusCode).toBe(400);
  });

  it("generates with gpt-image-2 on the caller's own key and never returns the key", async () => {
    saveKey();
    fetchMock.mockResolvedValueOnce(imgResponse());
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'a red car', aspect_ratio: '16:9', variants: 1 }));
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.model).toBe('gpt-image-2');
    expect(body.images[0].url).toMatch(/^data:image\/png;base64,/);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect(init?.headers.Authorization).toBe(`Bearer ${GOOD_KEY}`);
    expect(JSON.parse(init?.body)).toMatchObject({ model: 'gpt-image-2', size: '1536x1024' });
    expect(res.body).not.toContain(GOOD_KEY);
  });

  it('falls back through gpt-image-1 to dall-e-3 when the account lacks the newer image models', async () => {
    saveKey();
    const missing = (status: number) => ({
      ok: false,
      status,
      json: async () => ({ error: { code: 'invalid_value', message: "The model 'x' does not exist." } }),
      text: async () => JSON.stringify({ error: { code: 'invalid_value', message: "The model 'x' does not exist." } }),
      clone() {
        return this;
      },
    });
    fetchMock.mockResolvedValueOnce(missing(400)).mockResolvedValueOnce(missing(403)).mockResolvedValueOnce(imgResponse());
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'a red car' }));
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).model).toBe('dall-e-3');
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1].body).model).toBe('gpt-image-2');
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1].body).model).toBe('gpt-image-1');
    expect(JSON.parse(fetchMock.mock.calls[2]?.[1].body)).toMatchObject({ model: 'dall-e-3', response_format: 'b64_json' });
  });

  it('does not retry another model when the prompt itself is rejected', async () => {
    saveKey();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: { code: 'content_policy_violation', message: 'Your prompt was rejected.' } }),
      text: async () => JSON.stringify({ error: { code: 'content_policy_violation', message: 'Your prompt was rejected.' } }),
      clone() {
        return this;
      },
    });
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'blocked' }));
    expect(res.statusCode).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses the edits endpoint when seeds are supplied', async () => {
    saveKey();
    fetchMock.mockResolvedValueOnce(imgResponse());
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'make it blue', seeds: [PNG] }));
    expect(res.statusCode).toBe(200);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.openai.com/v1/images/edits');
  });

  it('rejects seeds that are not image data URLs', async () => {
    saveKey();
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'x', seeds: ['http://evil.example/a.png'] }));
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns an upstream 401 into the add-your-key prompt, not a fake image', async () => {
    saveKey();
    fetchMock.mockResolvedValueOnce(imgResponse(401));
    const { handler } = require(fnPath('openai-image.js'));
    const res = await handler(authed({ prompt: 'a red car' }));
    expect(res.statusCode).toBe(428);
  });

  it('maps aspect ratios to supported sizes', () => {
    const { sizeFor } = require(fnPath('openai-image.js'));
    expect(sizeFor('1:1')).toBe('1024x1024');
    expect(sizeFor('16:9')).toBe('1536x1024');
    expect(sizeFor('9:16')).toBe('1024x1536');
    expect(sizeFor('garbage')).toBe('1024x1024');
  });
});
