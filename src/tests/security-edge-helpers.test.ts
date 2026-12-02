/**
 * Behavioural tests for supabase/functions/_shared/auth.ts (pure helpers). Deno is not available in
 * CI, so the remote supabase-js import is mocked and `Deno.env` is stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpc = vi.fn();
const getUser = vi.fn();

vi.mock('https://esm.sh/@supabase/supabase-js@2', () => ({
  createClient: () => ({ auth: { getUser }, rpc }),
}));

const env: Record<string, string | undefined> = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon',
};

let auth: typeof import('../../supabase/functions/_shared/auth');

beforeEach(async () => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } });
  rpc.mockReset();
  getUser.mockReset();
  delete env['FUNCTION_ALLOW_ORIGINS'];
  delete env['AI_DAILY_QUOTA'];
  delete env['AI_QUOTA_ENABLED'];
  auth = await import('../../supabase/functions/_shared/auth');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const req = (body?: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('https://fn.example/test', { method: 'POST', body, headers });

describe('requireUser', () => {
  it('rejects a request without a Bearer token (401)', async () => {
    await expect(auth.requireUser(req('{}'))).rejects.toMatchObject({ status: 401 });
    expect(getUser).not.toHaveBeenCalled();
  });

  it('rejects an invalid token (401)', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: 'bad jwt' } });
    await expect(auth.requireUser(req('{}', { Authorization: 'Bearer nope' }))).rejects.toMatchObject({ status: 401 });
  });

  it('returns the user for a valid token', async () => {
    getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    const ctx = await auth.requireUser(req('{}', { Authorization: 'Bearer good' }));
    expect(ctx.user.id).toBe('u1');
    expect(ctx.token).toBe('good');
    expect(ctx.authHeader).toBe('Bearer good');
  });
});

describe('consumeQuota (optional: AI_QUOTA_ENABLED === "true")', () => {
  const ctx = () => ({ userClient: { rpc } }) as any;

  it('is a no-op that never calls the RPC when the quota is not enabled (default)', async () => {
    await expect(auth.consumeQuota(ctx())).resolves.toBeUndefined();
    await expect(auth.consumeQuotaUnlessDemo(ctx(), { demo: false })).resolves.toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
    env['AI_QUOTA_ENABLED'] = 'false';
    await auth.consumeQuota(ctx());
    expect(rpc).not.toHaveBeenCalled();
  });

  describe('when enabled', () => {
  beforeEach(() => {
    env['AI_QUOTA_ENABLED'] = 'true';
  });

  it('passes the default limit of 500 and resolves when under quota', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await expect(auth.consumeQuota(ctx())).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith('consume_ai_quota', { p_limit: 500 });
  });

  it('honours AI_DAILY_QUOTA', async () => {
    env['AI_DAILY_QUOTA'] = '7';
    rpc.mockResolvedValue({ data: true, error: null });
    await auth.consumeQuota(ctx());
    expect(rpc).toHaveBeenCalledWith('consume_ai_quota', { p_limit: 7 });
  });

  it('throws 429 when the quota is exceeded', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    await expect(auth.consumeQuota(ctx())).rejects.toMatchObject({ status: 429 });
  });

  it('fails closed (503) when the RPC errors', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'function does not exist' } });
    await expect(auth.consumeQuota(ctx())).rejects.toMatchObject({ status: 503 });
  });

  it('consumeQuotaUnlessDemo skips only for body.demo === true', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await auth.consumeQuotaUnlessDemo(ctx(), { demo: true });
    expect(rpc).not.toHaveBeenCalled();
    await auth.consumeQuotaUnlessDemo(ctx(), { demo: 'true', contact: { isMockData: true } });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  });
});

describe('readJsonLimited', () => {
  it('parses a small body', async () => {
    await expect(auth.readJsonLimited(req('{"a":1}'), 100)).resolves.toEqual({ a: 1 });
  });

  it('rejects by Content-Length with 413 before reading', async () => {
    await expect(auth.readJsonLimited(req('{}', { 'content-length': '5000' }), 100)).rejects.toMatchObject({ status: 413 });
  });

  it('rejects by streamed size with 413', async () => {
    const big = JSON.stringify({ pad: 'x'.repeat(500) });
    await expect(auth.readJsonLimited(req(big), 100)).rejects.toMatchObject({ status: 413 });
  });

  it('rejects invalid JSON with 400', async () => {
    await expect(auth.readJsonLimited(req('{nope'), 100)).rejects.toMatchObject({ status: 400 });
  });
});

describe('input helpers', () => {
  it('capArray / capString / capJson', () => {
    expect(auth.capArray([1, 2, 3], 2)).toEqual([1, 2]);
    expect(auth.capArray('nope', 2)).toEqual([]);
    expect(auth.capString('abcdef', 3)).toBe('abc');
    expect(auth.capString(42, 3)).toBe('');
    expect(auth.capJson({ a: 'x'.repeat(100) }, 10)).toHaveLength(10);
  });

  it('isValidEmail and stripCrLf', () => {
    expect(auth.isValidEmail('a@b.co')).toBe(true);
    expect(auth.isValidEmail('a@b')).toBe(false);
    expect(auth.isValidEmail('a b@c.com')).toBe(false);
    expect(auth.stripCrLf('Hi\r\nBcc: evil@x.com')).toBe('Hi Bcc: evil@x.com');
  });
});

describe('errors and CORS', () => {
  it('jsonError returns a generic body with the request id', async () => {
    const res = auth.jsonError(500, 'Internal server error', 'abc12345');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Internal server error', requestId: 'abc12345' });
  });

  it('handleError never leaks the thrown message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = auth.handleError(new Error('relation "secret_table" does not exist'), 'rid', 'fn');
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain('secret_table');
    spy.mockRestore();
  });

  it('handleError maps HttpError to its own status and message', async () => {
    const res = auth.handleError(new auth.HttpError(403, 'Forbidden'), 'rid', 'fn');
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Forbidden');
  });

  it('corsHeaders defaults to * and honours FUNCTION_ALLOW_ORIGINS', () => {
    expect(auth.corsHeaders(req())['Access-Control-Allow-Origin']).toBe('*');
    env['FUNCTION_ALLOW_ORIGINS'] = 'https://app.example.com, https://b.example.com';
    const ok = new Request('https://fn.example/x', { headers: { Origin: 'https://b.example.com' } });
    const bad = new Request('https://fn.example/x', { headers: { Origin: 'https://evil.example.com' } });
    expect(auth.corsHeaders(ok)['Access-Control-Allow-Origin']).toBe('https://b.example.com');
    expect(auth.corsHeaders(bad)['Access-Control-Allow-Origin']).toBeUndefined();
  });
});
