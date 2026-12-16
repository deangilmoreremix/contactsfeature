// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import { webcrypto, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fn = (name: string) => path.resolve(process.cwd(), 'netlify/functions', name);

const USER_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const USER_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const SECRET = randomBytes(32).toString('base64');
const API_KEY = 'sk-test-abcdefghijklmnopqrstuvwxyz0123456789';

type UserKeyModule = {
  encryptKey: (key: string, userId: string) => string;
  decryptKey: (ciphertext: string, userId: string) => string;
  getUserAi: (userId: string, client: unknown) => Promise<{ apiKey: string; model: string }>;
  AiKeyRequiredError: new (...args: never[]) => Error;
};
let uk: UserKeyModule;

beforeAll(() => {
  process.env['KEY_ENCRYPTION_SECRET'] = SECRET;
  uk = require(fn('_userKey.js'));
});

/** Fake service-role client returning canned rows per table. */
const fakeDb = (rows: Record<string, unknown>) => ({
  from: (table: string) => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: rows[table] ?? null, error: null }) }),
    }),
  }),
});

describe('user key encryption', () => {
  it('round-trips and never stores the plaintext', () => {
    const ct = uk.encryptKey(API_KEY, USER_A);
    expect(ct.startsWith('v1.')).toBe(true);
    expect(ct).not.toContain(API_KEY);
    expect(uk.decryptKey(ct, USER_A)).toBe(API_KEY);
  });

  it('uses a fresh IV each time', () => {
    expect(uk.encryptKey(API_KEY, USER_A)).not.toBe(uk.encryptKey(API_KEY, USER_A));
  });

  it('refuses to decrypt for a different user (AAD binding)', () => {
    const ct = uk.encryptKey(API_KEY, USER_A);
    expect(() => uk.decryptKey(ct, USER_B)).toThrow();
  });

  it('detects tampering', () => {
    const parts = uk.encryptKey(API_KEY, USER_A).split('.');
    parts[3] = Buffer.from('tampered-bytes!').toString('base64url');
    expect(() => uk.decryptKey(parts.join('.'), USER_A)).toThrow();
  });

  it('rejects a wrong-size secret', () => {
    const old = process.env['KEY_ENCRYPTION_SECRET'];
    process.env['KEY_ENCRYPTION_SECRET'] = Buffer.from('short').toString('base64');
    expect(() => uk.encryptKey(API_KEY, USER_A)).toThrow(/32 bytes/);
    process.env['KEY_ENCRYPTION_SECRET'] = old;
  });

  it('is readable by the Web Crypto scheme the edge functions use', async () => {
    // Mirrors supabase/functions/_shared/userKey.ts decryptKey (tag appended to ciphertext).
    const ct = uk.encryptKey(API_KEY, USER_A);
    const [, iv, tag, body] = ct.split('.').map((p: string, i: number) => (i === 0 ? p : Buffer.from(p, 'base64url')));
    const joined = Buffer.concat([body as Buffer, tag as Buffer]);
    const key = await webcrypto.subtle.importKey('raw', Buffer.from(SECRET, 'base64'), 'AES-GCM', false, ['decrypt']);
    const plain = await webcrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as Buffer, additionalData: new TextEncoder().encode(USER_A) },
      key,
      joined,
    );
    expect(new TextDecoder().decode(plain)).toBe(API_KEY);
  });

  it('edge helper keeps the same format and AAD scheme', () => {
    const src = readFileSync(path.resolve(process.cwd(), 'supabase/functions/_shared/userKey.ts'), 'utf8');
    expect(src).toContain('"v1"');
    expect(src).toContain('additionalData: new TextEncoder().encode(userId)');
    expect(src).toContain('KEY_ENCRYPTION_SECRET');
  });
});

describe('getUserAi', () => {
  it('throws AiKeyRequiredError (428, ai_key_required) when no key is saved', async () => {
    const err = await uk.getUserAi(USER_A, fakeDb({})).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(uk.AiKeyRequiredError);
    expect((err as { status: number }).status).toBe(428);
    expect((err as { code: string }).code).toBe('ai_key_required');
  });

  it('returns the decrypted key and preferred allowlisted model', async () => {
    const ciphertext = uk.encryptKey(API_KEY, USER_A);
    const out = await uk.getUserAi(
      USER_A,
      fakeDb({ user_ai_keys: { ciphertext }, user_ai_settings: { preferred_model: 'gpt-5.2-pro' } }),
    );
    expect(out).toEqual({ apiKey: API_KEY, model: 'gpt-5.2-pro' });
  });

  it('ignores a preferred model outside the allowlist', async () => {
    const ciphertext = uk.encryptKey(API_KEY, USER_A);
    const out = await uk.getUserAi(
      USER_A,
      fakeDb({ user_ai_keys: { ciphertext }, user_ai_settings: { preferred_model: 'gpt-4o' } }),
    );
    expect(out.model).toBe(process.env['SMARTCRM_MODEL'] || 'gpt-5.2');
  });

  it("treats another user's ciphertext as a missing key", async () => {
    const ciphertext = uk.encryptKey(API_KEY, USER_B);
    const err = await uk.getUserAi(USER_A, fakeDb({ user_ai_keys: { ciphertext } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(uk.AiKeyRequiredError);
  });
});
