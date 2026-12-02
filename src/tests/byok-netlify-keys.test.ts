// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadCjs, makeKeyStore, okJson, event, SECRET, UA, UB } from './byok-netlify-helpers';

// Shared contract vector (also documented in netlify/functions/_userKeys.js; the Deno edge side checks the same string).
const VECTOR = {
  secret: 'test-secret-for-byok-vectors-0123',
  ivHex: '000102030405060708090a0b',
  plaintext: 'sk-test-1234567890abcdefghij',
  stored: 'v1.AAECAwQFBgcICQoL.z_eCqHIH6tgjWJOWN7pewSAUvg9zgcs_9AXMcCroMqW_NNEpULbI-gUP9jI',
};

describe('BYOK encryption (netlify/functions/_userKeys.js)', () => {
  beforeEach(() => { process.env['API_KEY_ENCRYPTION_SECRET'] = SECRET; });
  afterEach(() => { delete process.env['API_KEY_ENCRYPTION_SECRET']; });

  const keys = () => loadCjs('_userKeys.js', makeKeyStore().stubs);

  it('matches the fixed cross-runtime vector (AES-256-GCM, iv 12 bytes, ciphertext||tag, base64url)', () => {
    const { encryptKey, decryptKey } = keys();
    const out = encryptKey(VECTOR.plaintext, { iv: Buffer.from(VECTOR.ivHex, 'hex') });
    expect(out).toBe(VECTOR.stored);
    expect(decryptKey(VECTOR.stored)).toBe(VECTOR.plaintext);
    const [v, iv, body] = out.split('.');
    expect(v).toBe('v1');
    expect(Buffer.from(iv, 'base64url')).toHaveLength(12);
    expect(Buffer.from(body, 'base64url')).toHaveLength(VECTOR.plaintext.length + 16);
  });

  it('round-trips with a random IV and never produces the same ciphertext twice', () => {
    const { encryptKey, decryptKey } = keys();
    const a = encryptKey('sk-roundtrip-abcdefghijklmnop');
    const b = encryptKey('sk-roundtrip-abcdefghijklmnop');
    expect(a).not.toBe(b);
    expect(decryptKey(a)).toBe('sk-roundtrip-abcdefghijklmnop');
    expect(a).not.toContain('roundtrip');
  });

  it('rejects tampering, a wrong secret and unknown formats', () => {
    const { encryptKey, decryptKey } = keys();
    const stored = encryptKey('sk-tamper-abcdefghijklmnopq');
    const parts = stored.split('.');
    const flipped = Buffer.from(parts[2], 'base64url'); flipped[0] ^= 1;
    expect(() => decryptKey(`${parts[0]}.${parts[1]}.${flipped.toString('base64url')}`)).toThrow();
    expect(() => decryptKey('v2.a.b')).toThrow(/format/);
    process.env['API_KEY_ENCRYPTION_SECRET'] = 'another-secret-another-secret';
    expect(() => decryptKey(stored)).toThrow();
  });

  it('fails closed with a clear server error when API_KEY_ENCRYPTION_SECRET is missing or too short', () => {
    const { encryptKey, decryptKey } = keys();
    delete process.env['API_KEY_ENCRYPTION_SECRET'];
    expect(() => encryptKey('sk-x')).toThrow(/API_KEY_ENCRYPTION_SECRET/);
    process.env['API_KEY_ENCRYPTION_SECRET'] = 'short';
    expect(() => decryptKey(VECTOR.stored)).toThrow(/API_KEY_ENCRYPTION_SECRET/);
  });

  it('the TypeScript side (lib/core/userKeys) decrypts the same vector', async () => {
    vi.resetModules();
    vi.doMock('../../lib/core/supabaseClient', () => ({ supabase: {} }));
    process.env['API_KEY_ENCRYPTION_SECRET'] = VECTOR.secret;
    const lib = await import('../../lib/core/userKeys');
    expect(await lib.decryptKey(VECTOR.stored)).toBe(VECTOR.plaintext);
    vi.doUnmock('../../lib/core/supabaseClient');
  });
});

describe('user key store (getUserKey / requireUserKey / save / delete / list)', () => {
  beforeEach(() => { process.env['API_KEY_ENCRYPTION_SECRET'] = SECRET; });
  afterEach(() => { delete process.env['API_KEY_ENCRYPTION_SECRET']; });

  it('saves encrypted, reads back per user, caches for 5 minutes and invalidates on save / delete', async () => {
    const store = makeKeyStore();
    const k = loadCjs('_userKeys.js', store.stubs);
    await k.saveUserKey(UA, 'openai', 'sk-user-a-abcdefghijklmnopqrstu');
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]['encrypted_key']).toMatch(/^v1\./);
    expect(store.rows[0]['encrypted_key']).not.toContain('sk-user-a');
    expect(store.rows[0]['key_hint']).toBe('rstu');

    expect(await k.getUserKey(UA, 'openai')).toBe('sk-user-a-abcdefghijklmnopqrstu');
    expect(await k.getUserKey(UB, 'openai')).toBeNull();
    const reads = () => store.queries.filter((q) => q.op === 'select').length;
    const before = reads();
    await k.getUserKey(UA, 'openai');
    expect(reads()).toBe(before); // served from the cache

    await k.saveUserKey(UA, 'openai', 'sk-user-a-NEWKEYabcdefghijklmn');
    expect(await k.getUserKey(UA, 'openai')).toBe('sk-user-a-NEWKEYabcdefghijklmn'); // cache invalidated by save
    await k.deleteUserKey(UA, 'openai');
    expect(await k.getUserKey(UA, 'openai')).toBeNull(); // and by delete
  });

  it('requireUserKey throws NoApiKeyError (402 NO_API_KEY) and listUserKeys never returns the key', async () => {
    const store = makeKeyStore();
    const k = loadCjs('_userKeys.js', store.stubs);
    await expect(k.requireUserKey(UA, 'openai')).rejects.toMatchObject({ statusCode: 402, code: 'NO_API_KEY', provider: 'openai', message: 'Add your OpenAI API key in Settings to use this feature.' });
    expect(new k.NoApiKeyError('elevenlabs').message).toContain('ElevenLabs');
    await k.saveUserKey(UA, 'openai', 'sk-user-a-abcdefghijklmnopqrstu');
    await k.saveUserKey(UA, 'elevenlabs', 'xi-eleven-abcdefghijklmnopqrstuv');
    const list = await k.listUserKeys(UA);
    expect(list.map((r: any) => r.provider).sort()).toEqual(['elevenlabs', 'openai']);
    expect(Object.keys(list[0]).sort()).toEqual(['hint', 'provider', 'updated_at']);
    expect(JSON.stringify(list)).not.toContain('sk-user-a');
  });

  it('validateProviderKey: 401/403 invalid, network error "could not verify", 2xx ok (provider specific request)', async () => {
    const k = loadCjs('_userKeys.js', makeKeyStore().stubs);
    const fetchMock = vi.fn(async (_url: string, _init?: any) => okJson({}, 200));
    vi.stubGlobal('fetch', fetchMock);
    expect(await k.validateProviderKey('openai', 'sk-abc')).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/models');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk-abc');
    expect(await k.validateProviderKey('elevenlabs', 'xi-abc')).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.elevenlabs.io/v1/user');
    expect(fetchMock.mock.calls[1][1].headers['xi-api-key']).toBe('xi-abc');
    fetchMock.mockResolvedValueOnce(okJson({}, 401));
    expect(await k.validateProviderKey('openai', 'sk-abc')).toMatchObject({ ok: false, message: expect.stringContaining('rejected') });
    fetchMock.mockResolvedValueOnce(okJson({}, 403));
    expect((await k.validateProviderKey('openai', 'sk-abc')).ok).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
    expect(await k.validateProviderKey('openai', 'sk-abc')).toMatchObject({ ok: false, message: expect.stringContaining('Could not verify') });
    vi.unstubAllGlobals();
  });
});

describe('api-keys function', () => {
  const GOOD = 'sk-live-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123';
  let store: ReturnType<typeof makeKeyStore>;
  let handler: any;
  let fetchMock: ReturnType<typeof vi.fn>;
  let logged: string[];

  beforeEach(() => {
    process.env['API_KEY_ENCRYPTION_SECRET'] = SECRET;
    store = makeKeyStore();
    handler = loadCjs('api-keys.js', store.stubs).handler;
    fetchMock = vi.fn(async () => okJson({ data: [] }, 200));
    vi.stubGlobal('fetch', fetchMock);
    logged = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: any[]) => { logged.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
    }
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env['API_KEY_ENCRYPTION_SECRET']; });

  const call = async (userId: string | null, body: unknown) => {
    const res = await handler(event(userId, body));
    return { status: res.statusCode, body: res.body, json: res.body ? JSON.parse(res.body) : null, headers: res.headers };
  };

  it('requires authentication and POST, answers CORS preflight', async () => {
    expect((await call(null, { action: 'list' })).status).toBe(401);
    expect((await handler({ httpMethod: 'GET', headers: { authorization: `Bearer good-${UA}` }, body: '' })).statusCode).toBe(405);
    expect((await handler({ httpMethod: 'OPTIONS', headers: {}, body: '' })).statusCode).toBe(200);
  });

  it('save: verifies with the provider, stores encrypted and returns only { saved, key: { provider, hint } }', async () => {
    const res = await call(UA, { action: 'save', provider: 'openai', apiKey: GOOD });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ saved: true, key: { provider: 'openai', hint: '0123' } });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/models');
    expect(store.rows[0]).toMatchObject({ user_id: UA, provider: 'openai', key_hint: '0123' });
    expect(store.rows[0]['encrypted_key']).not.toContain(GOOD);
    expect(res.body).not.toContain(GOOD);
  });

  it('save: an invalid key (401 from the provider) is NOT stored', async () => {
    fetchMock.mockResolvedValue(okJson({ error: { message: `Incorrect API key provided: ${GOOD}` } }, 401));
    const res = await call(UA, { action: 'save', provider: 'openai', apiKey: GOOD });
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ saved: false });
    expect(store.rows).toHaveLength(0);
    expect(res.body).not.toContain(GOOD);
  });

  it('save: a key that cannot be verified (network error) is NOT stored either', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const res = await call(UA, { action: 'save', provider: 'elevenlabs', apiKey: 'xi-abcdefghijklmnopqrstuvwxyz' });
    expect(res.status).toBe(422);
    expect(store.rows).toHaveLength(0);
  });

  it('save: validates the format before any provider call', async () => {
    for (const apiKey of ['sk-short', 'sk-has space-in-it-abcdefghijklmn', `sk-${'x'.repeat(400)}`, 'not-an-openai-key-abcdefghijklmnop', undefined, 12345]) {
      const res = await call(UA, { action: 'save', provider: 'openai', apiKey });
      expect(res.status, String(apiKey)).toBe(400);
    }
    expect((await call(UA, { action: 'save', provider: 'azure', apiKey: GOOD })).status).toBe(400);
    expect((await call(UA, { action: 'nope' })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  it('list returns provider, hint and updated_at only, scoped to the caller', async () => {
    await call(UA, { action: 'save', provider: 'openai', apiKey: GOOD });
    await call(UB, { action: 'save', provider: 'openai', apiKey: 'sk-other-user-ABCDEFGHIJKLMNOPQR99' });
    const res = await call(UA, { action: 'list' });
    expect(res.json.keys).toHaveLength(1);
    expect(Object.keys(res.json.keys[0]).sort()).toEqual(['hint', 'provider', 'updated_at']);
    expect(res.json.keys[0]).toMatchObject({ provider: 'openai', hint: '0123' });
    expect(res.body).not.toContain(GOOD);
    expect(res.body).not.toContain('sk-other-user');
  });

  it('test uses the stored key (never one from the request) and delete removes it', async () => {
    expect((await call(UA, { action: 'test', provider: 'openai' })).json).toMatchObject({ ok: false });
    await call(UA, { action: 'save', provider: 'openai', apiKey: GOOD });
    fetchMock.mockClear();
    const t = await call(UA, { action: 'test', provider: 'openai', apiKey: 'sk-ignored-ABCDEFGHIJKLMNOPQRSTUV' });
    expect(t.json).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${GOOD}`);
    const d = await call(UA, { action: 'delete', provider: 'openai' });
    expect(d.json).toEqual({ deleted: true });
    expect(store.rows).toHaveLength(0);
  });

  it('the key never appears in any response or log line, including error paths', async () => {
    const seen: string[] = [];
    seen.push((await call(UA, { action: 'save', provider: 'openai', apiKey: GOOD })).body);
    store.failNext.value = true;
    const failed = await call(UA, { action: 'save', provider: 'openai', apiKey: GOOD });
    seen.push(failed.body);
    expect(failed.status).toBe(500);
    expect(failed.json.error).toBe('Could not update your API keys. Please try again.'); // generic
    expect(failed.body).not.toContain('boom');
    fetchMock.mockResolvedValue(okJson({}, 401));
    seen.push((await call(UA, { action: 'save', provider: 'openai', apiKey: `${GOOD}9` })).body);
    seen.push((await call(UA, { action: 'test', provider: 'openai' })).body);
    for (const s of [...seen, ...logged]) {
      expect(s).not.toContain(GOOD);
      expect(s).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    }
  });

  it('rate limits save/test to 20 per user per hour', async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await call(UA, { action: 'test', provider: 'openai' })).status;
    expect(last).toBe(429);
    expect((await call(UB, { action: 'test', provider: 'openai' })).status).toBe(200); // other users unaffected
    expect((await call(UA, { action: 'list' })).status).toBe(200); // list is not counted
  });
});
