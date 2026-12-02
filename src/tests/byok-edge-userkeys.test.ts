// @vitest-environment node
/**
 * BYOK behaviour of the Supabase edge shared helpers (_shared/userKeys.ts, responses.ts, auth.ts).
 * Deno is unavailable in CI: `Deno.env` and the remote supabase-js import are stubbed and fetch is mocked.
 * The stored-key format is shared with netlify/functions/_userKeys.js:
 *   v1.<base64url(12-byte iv)>.<base64url(ciphertext || 16-byte tag)>, AES-256-GCM, key = SHA-256(secret).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';

vi.mock('https://esm.sh/@supabase/supabase-js@2', () => ({
  createClient: () => ({ auth: { getUser: async (t: string) => ({ data: { user: { id: t } }, error: null }) } }),
}));

const SECRET = 'a-test-encryption-secret-of-32-chars!';
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

/** Node-side encrypt in the documented shared format. */
function encryptLikeNetlify(plain: string, secret = SECRET): string {
  const key = createHash('sha256').update(secret, 'utf8').digest();
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return `v1.${iv.toString('base64url')}.${Buffer.concat([ct, tag]).toString('base64url')}`;
}

const env: Record<string, string | undefined> = {};
let userKeys: typeof import('../../supabase/functions/_shared/userKeys');
let responses: typeof import('../../supabase/functions/_shared/responses');
let auth: typeof import('../../supabase/functions/_shared/auth');
const fetchMock = vi.fn();

beforeEach(async () => {
  for (const k of Object.keys(env)) delete env[k];
  Object.assign(env, {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    API_KEY_ENCRYPTION_SECRET: SECRET,
  });
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  userKeys = await import('../../supabase/functions/_shared/userKeys');
  responses = await import('../../supabase/functions/_shared/responses');
  auth = await import('../../supabase/functions/_shared/auth');
  userKeys.clearUserKeyCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const openaiOk = (text = '{"ok":true}') => json({ id: 'r1', model: 'm', status: 'completed', output_text: text });

/** fetch mock: user_api_keys rows by user id, plus a handler for OpenAI calls. */
function wireFetch(rows: Record<string, string>, openai: (auth: string) => Response) {
  fetchMock.mockImplementation(async (url: string, init: any) => {
    if (String(url).includes('/rest/v1/user_api_keys')) {
      expect(init.headers.apikey).toBe('service-role');
      const uid = new URL(String(url)).searchParams.get('user_id')!.replace('eq.', '');
      return json(rows[uid] ? [{ encrypted_key: rows[uid] }] : []);
    }
    return openai(init.headers.Authorization);
  });
}

describe('decryptKey', () => {
  it('decrypts a value encrypted with the shared v1 AES-256-GCM format', async () => {
    const stored = encryptLikeNetlify('sk-test-abc123');
    await expect(userKeys.decryptKey(stored, SECRET)).resolves.toBe('sk-test-abc123');
  });

  it('decrypts a fixed known vector (format regression guard)', async () => {
    // key = sha256(SECRET); iv = 12 zero bytes; plaintext "sk-fixed-vector"
    const key = createHash('sha256').update(SECRET).digest();
    const iv = Buffer.alloc(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update('sk-fixed-vector'), c.final(), c.getAuthTag()]);
    const stored = `v1.${iv.toString('base64url')}.${ct.toString('base64url')}`;
    await expect(userKeys.decryptKey(stored, SECRET)).resolves.toBe('sk-fixed-vector');
  });

  it('rejects the wrong secret, tampering, bad versions, short secrets', async () => {
    const stored = encryptLikeNetlify('sk-x');
    await expect(userKeys.decryptKey(stored, 'another-secret-that-is-long-enough')).rejects.toThrow();
    const parts = stored.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
    await expect(userKeys.decryptKey(tampered, SECRET)).rejects.toThrow();
    await expect(userKeys.decryptKey(stored.replace('v1.', 'v2.'), SECRET)).rejects.toThrow();
    await expect(userKeys.decryptKey('garbage', SECRET)).rejects.toThrow();
    await expect(userKeys.decryptKey(stored, 'short')).rejects.toThrow();
  });
});

describe('getUserKey / requireUserKey / keyForRequest', () => {
  it('reads with the service role, decrypts, and caches per isolate', async () => {
    wireFetch({ [U1]: encryptLikeNetlify('sk-user-one') }, () => openaiOk());
    await expect(userKeys.getUserKey(U1)).resolves.toBe('sk-user-one');
    await expect(userKeys.getUserKey(U1)).resolves.toBe('sk-user-one');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain(`user_id=eq.${U1}`);
    expect(url).toContain('provider=eq.openai');
  });

  it('returns null without a key and requireUserKey throws a typed 402 NO_API_KEY', async () => {
    wireFetch({}, () => openaiOk());
    await expect(userKeys.getUserKey(U1)).resolves.toBeNull();
    const err = await userKeys.requireUserKey(U1).catch((e) => e);
    expect(userKeys.isUserKeyError(err)).toBe(true);
    expect(err.status).toBe(402);
    expect(err.toBody()).toEqual({ error: 'Add your OpenAI API key in Settings to use this feature.', code: 'NO_API_KEY', provider: 'openai' });
  });

  it('fails closed when API_KEY_ENCRYPTION_SECRET is unset or too short', async () => {
    delete env['API_KEY_ENCRYPTION_SECRET'];
    await expect(userKeys.getUserKey(U1)).rejects.toMatchObject({ code: 'KEY_SERVICE_UNAVAILABLE', status: 500 });
    env['API_KEY_ENCRYPTION_SECRET'] = 'short';
    await expect(userKeys.getUserKey(U1)).rejects.toMatchObject({ code: 'KEY_SERVICE_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never falls back to OPENAI_API_KEY unless ALLOW_PLATFORM_KEY === "true"', async () => {
    wireFetch({}, () => openaiOk());
    env['OPENAI_API_KEY'] = 'sk-platform';
    await expect(userKeys.keyForRequest(U1)).rejects.toMatchObject({ code: 'NO_API_KEY' });
    env['ALLOW_PLATFORM_KEY'] = 'yes';
    await expect(userKeys.keyForRequest(U1)).rejects.toMatchObject({ code: 'NO_API_KEY' });
    env['ALLOW_PLATFORM_KEY'] = 'true';
    await expect(userKeys.keyForRequest(U1)).resolves.toBe('sk-platform');
    // the user's own key always wins
    wireFetch({ [U1]: encryptLikeNetlify('sk-own') }, () => openaiOk());
    userKeys.clearUserKeyCache();
    await expect(userKeys.keyForRequest(U1)).resolves.toBe('sk-own');
  });

  it('rejects a non-UUID user id without querying', async () => {
    await expect(userKeys.getUserKey('1&select=*')).rejects.toMatchObject({ code: 'KEY_SERVICE_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('responses helper uses the caller key and maps provider failures to 402', () => {
  it('createText sends the explicit apiKey and the resolved user key as the Bearer token', async () => {
    const seen: string[] = [];
    wireFetch({ [U1]: encryptLikeNetlify('sk-user-one') }, (a) => { seen.push(a); return openaiOk('hello'); });
    await expect(responses.createText({ instructions: 'i', input: 'x', userId: U1 })).resolves.toBe('hello');
    await expect(responses.createText({ instructions: 'i', input: 'x', apiKey: 'sk-explicit' })).resolves.toBe('hello');
    expect(seen).toEqual(['Bearer sk-user-one', 'Bearer sk-explicit']);
  });

  it('without a key createText throws NO_API_KEY and never calls OpenAI', async () => {
    wireFetch({}, () => openaiOk());
    await expect(responses.createText({ instructions: 'i', input: 'x', userId: U1 })).rejects.toMatchObject({ code: 'NO_API_KEY', status: 402 });
    expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes('api.openai.com'))).toBe(true);
  });

  it('OpenAI 401 -> 402 INVALID_API_KEY (and the cached key is dropped)', async () => {
    wireFetch({ [U1]: encryptLikeNetlify('sk-bad') }, () => json({ error: { code: 'invalid_api_key' } }, 401));
    const err = await responses.createText({ instructions: 'i', input: 'x', userId: U1 }).catch((e) => e);
    expect(err.toBody()).toEqual({ error: 'Your OpenAI API key was rejected. Update it in Settings.', code: 'INVALID_API_KEY', provider: 'openai' });
    await userKeys.getUserKey(U1);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('user_api_keys')).length).toBe(2);
  });

  it('OpenAI insufficient_quota -> 402 PROVIDER_QUOTA; other 429 stays a 502-class AiServiceError', async () => {
    wireFetch({ [U1]: encryptLikeNetlify('sk-q') }, () => json({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }, 429));
    const err = await responses.createText({ instructions: 'i', input: 'x', userId: U1 }).catch((e) => e);
    expect(err.toBody()).toEqual({ error: 'Your OpenAI account has no remaining quota.', code: 'PROVIDER_QUOTA', provider: 'openai' });

    wireFetch({ [U1]: encryptLikeNetlify('sk-q') }, () => json({ error: { code: 'rate_limit_exceeded', message: 'slow down' } }, 429));
    const rate = await responses.createText({ instructions: 'i', input: 'x', userId: U1 }).catch((e) => e);
    expect(rate.name).toBe('AiServiceError');
  });
});

describe('request context: withCors + requireUser bind the verified user', () => {
  const mk = () =>
    auth.withCors(async (req) => {
      const requestId = 'rid';
      try {
        await auth.requireUser(req);
        const text = await responses.createText({ instructions: 'i', input: 'x' }); // no userId: resolved from the request
        return auth.jsonOk({ text }, req);
      } catch (e) {
        return auth.handleError(e, requestId, 'test', req);
      }
    });
  const call = (fn: (r: Request) => Promise<Response>, user: string) =>
    fn(new Request('https://fn.example/t', { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${user}` } }));

  it('each concurrent request uses its own user key', async () => {
    const seen: string[] = [];
    wireFetch(
      { [U1]: encryptLikeNetlify('sk-one'), [U2]: encryptLikeNetlify('sk-two') },
      (a) => { seen.push(a); return openaiOk('ok'); },
    );
    const fn = mk();
    const [a, b] = await Promise.all([call(fn, U1), call(fn, U2)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(seen.sort()).toEqual(['Bearer sk-one', 'Bearer sk-two']);
  });

  it('handleError answers HTTP 402 {error, code, provider} for a user without a key', async () => {
    wireFetch({}, () => openaiOk());
    const res = await call(mk(), U1);
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body).toMatchObject({ error: 'Add your OpenAI API key in Settings to use this feature.', code: 'NO_API_KEY', provider: 'openai' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy();
  });

  it('handleError maps a rejected key to 402 INVALID_API_KEY', async () => {
    wireFetch({ [U1]: encryptLikeNetlify('sk-bad') }, () => json({}, 401));
    const res = await call(mk(), U1);
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: 'INVALID_API_KEY', provider: 'openai' });
  });
});
