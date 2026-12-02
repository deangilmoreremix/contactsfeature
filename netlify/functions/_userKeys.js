/**
 * BYOK (bring-your-own-key): per-user provider API keys, stored encrypted in public.user_api_keys.
 *
 * The platform owner supplies NO provider key. Every AI / voice / image call made on a user's behalf uses THAT
 * user's key; background automations use the key of the user who owns the data. With no key the call fails with
 * HTTP 402 { error, code: 'NO_API_KEY', provider }. The only way to use a platform key is the dev escape hatch
 * ALLOW_PLATFORM_KEY === 'true' (default off).
 *
 * Providers: 'openai' (text, vision, image, embeddings, TTS fallback, transcription), 'elevenlabs' (voice).
 *
 * Encryption (shared contract, the Deno edge functions implement the same format with WebCrypto):
 *   algorithm : AES-256-GCM
 *   key       : SHA-256 digest (32 bytes) of env API_KEY_ENCRYPTION_SECRET (required, >= 16 chars, fail closed)
 *   iv        : 12 random bytes
 *   stored    : `v1.<base64url(iv)>.<base64url(ciphertext || 16-byte auth tag)>`
 *               (WebCrypto's AES-GCM output order. Node: cipher.update + cipher.final, then getAuthTag().)
 *   key_hint  : last 4 chars of the plaintext key (shown as `...abcd`)
 *
 * Test vector (also asserted in src/tests/byok-netlify-keys.test.ts):
 *   API_KEY_ENCRYPTION_SECRET = 'test-secret-for-byok-vectors-0123'
 *   iv (hex)                  = '000102030405060708090a0b'
 *   plaintext                 = 'sk-test-1234567890abcdefghij'
 *   stored                    = 'v1.AAECAwQFBgcICQoL.z_eCqHIH6tgjWJOWN7pewSAUvg9zgcs_9AXMcCroMqW_NNEpULbI-gUP9jI'
 *
 * Keys are never logged or echoed. The service-role client is required (the table has RLS and no policies).
 */

const PROVIDERS = ['openai', 'elevenlabs'];
const CACHE_TTL_MS = 5 * 60 * 1000;
const PROVIDER_LABEL = { openai: 'OpenAI', elevenlabs: 'ElevenLabs' };

const cache = new Map(); // `${userId}:${provider}` -> { key, expires }

class NoApiKeyError extends Error {
  constructor(provider = 'openai') {
    super(`Add your ${PROVIDER_LABEL[provider] || 'provider'} API key in Settings to use this feature.`);
    this.name = 'NoApiKeyError';
    this.statusCode = 402;
    this.code = 'NO_API_KEY';
    this.provider = provider;
  }
}

function assertProvider(provider) {
  if (!PROVIDERS.includes(provider)) {
    const err = new Error('Unsupported provider');
    err.statusCode = 400;
    throw err;
  }
}

function serverConfigError(message) {
  const err = new Error(message);
  err.statusCode = 500;
  err.code = 'ENCRYPTION_NOT_CONFIGURED';
  return err;
}

function encryptionKey() {
  const secret = process.env.API_KEY_ENCRYPTION_SECRET;
  if (!secret || secret.length < 16) {
    throw serverConfigError('API_KEY_ENCRYPTION_SECRET is not configured on the server (minimum 16 characters)');
  }
  return require('crypto').createHash('sha256').update(secret, 'utf8').digest();
}

/** Encrypts a plaintext key. `opts.iv` (12-byte Buffer) exists only so tests can pin the IV. */
function encryptKey(plain, opts = {}) {
  if (typeof plain !== 'string' || !plain) throw new Error('Nothing to encrypt');
  const crypto = require('crypto');
  const key = encryptionKey();
  const iv = opts.iv || crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const body = Buffer.concat([ct, cipher.getAuthTag()]);
  return `v1.${Buffer.from(iv).toString('base64url')}.${body.toString('base64url')}`;
}

function decryptKey(stored) {
  const parts = typeof stored === 'string' ? stored.split('.') : [];
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('Unsupported key format');
  const crypto = require('crypto');
  const key = encryptionKey();
  const iv = Buffer.from(parts[1], 'base64url');
  const body = Buffer.from(parts[2], 'base64url');
  if (iv.length !== 12 || body.length < 17) throw new Error('Malformed key');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString('utf8');
}

function keyHint(plain) {
  return String(plain).slice(-4);
}

const cacheId = (userId, provider) => `${userId}:${provider}`;

function db() {
  return require('./_supabaseClient').supabase;
}

/** Plaintext key for the user, or null when none is saved. Throws (503) if the key store cannot be read. */
async function getUserKey(userId, provider) {
  assertProvider(provider);
  if (!userId) return null;
  const id = cacheId(userId, provider);
  const hit = cache.get(id);
  if (hit && hit.expires > Date.now()) return hit.key;
  cache.delete(id);

  const { data, error } = await db()
    .from('user_api_keys').select('encrypted_key').eq('user_id', userId).eq('provider', provider).maybeSingle();
  if (error) {
    const err = new Error('Could not read the API key store');
    err.statusCode = 503;
    throw err;
  }
  if (!data || !data.encrypted_key) return null;
  let plain;
  try { plain = decryptKey(data.encrypted_key); } catch (e) {
    if (e && e.code === 'ENCRYPTION_NOT_CONFIGURED') throw e;
    const err = new Error('Saved API key could not be decrypted');
    err.statusCode = 500;
    err.code = 'KEY_UNREADABLE';
    throw err;
  }
  cache.set(id, { key: plain, expires: Date.now() + CACHE_TTL_MS });
  return plain;
}

async function requireUserKey(userId, provider) {
  const key = await getUserKey(userId, provider);
  if (!key) throw new NoApiKeyError(provider);
  return key;
}

async function saveUserKey(userId, provider, plain) {
  assertProvider(provider);
  const encrypted = encryptKey(plain);
  const { error } = await db().from('user_api_keys').upsert({
    user_id: userId, provider, encrypted_key: encrypted, key_hint: keyHint(plain), updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,provider' });
  cache.delete(cacheId(userId, provider));
  if (error) {
    const err = new Error('Could not save the API key');
    err.statusCode = 500;
    throw err;
  }
  return { provider, hint: keyHint(plain) };
}

async function deleteUserKey(userId, provider) {
  assertProvider(provider);
  const { error } = await db().from('user_api_keys').delete().eq('user_id', userId).eq('provider', provider);
  cache.delete(cacheId(userId, provider));
  if (error) {
    const err = new Error('Could not delete the API key');
    err.statusCode = 500;
    throw err;
  }
  return true;
}

/** [{ provider, hint, updated_at }] - never the key itself. */
async function listUserKeys(userId) {
  const { data, error } = await db().from('user_api_keys').select('provider, key_hint, updated_at').eq('user_id', userId);
  if (error) {
    const err = new Error('Could not read the API key store');
    err.statusCode = 503;
    throw err;
  }
  return (data || []).map((r) => ({ provider: r.provider, hint: r.key_hint, updated_at: r.updated_at }));
}

/**
 * Resolves the key to use for one call: explicit `apiKey`, else the user's saved key (`userId`), else (dev escape
 * hatch ALLOW_PLATFORM_KEY === 'true') the platform env key, else NoApiKeyError.
 */
async function resolveKey(provider, { userId, apiKey } = {}) {
  assertProvider(provider);
  if (apiKey) return apiKey;
  const platform = provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.ELEVENLABS_API_KEY;
  const allowPlatform = process.env.ALLOW_PLATFORM_KEY === 'true' && !!platform;
  if (userId) {
    let key = null;
    try { key = await getUserKey(userId, provider); } catch (e) { if (!allowPlatform) throw e; }
    if (key) return key;
  }
  if (allowPlatform) return platform;
  throw new NoApiKeyError(provider);
}

const resolveOpenAIKey = (opts) => resolveKey('openai', opts);

/**
 * Checks a key with the provider. Returns { ok, message }. 401/403 = invalid; network errors and other statuses
 * = "could not verify" (ok: false, so nothing invalid is ever stored).
 */
async function validateProviderKey(provider, plain) {
  assertProvider(provider);
  const req = provider === 'openai'
    ? { url: 'https://api.openai.com/v1/models', headers: { Authorization: `Bearer ${plain}` } }
    : { url: 'https://api.elevenlabs.io/v1/user', headers: { 'xi-api-key': plain } };
  const label = PROVIDER_LABEL[provider];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(req.url, { method: 'GET', headers: req.headers, signal: controller.signal });
    if (res.ok) return { ok: true, message: `${label} key verified.` };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: `${label} rejected this key. Check that it is correct and active.` };
    }
    return { ok: false, message: `Could not verify the ${label} key (status ${res.status}). Try again shortly.` };
  } catch {
    return { ok: false, message: `Could not verify the ${label} key right now. Try again shortly.` };
  } finally {
    clearTimeout(timer);
  }
}

function clearCache() { cache.clear(); }

module.exports = {
  PROVIDERS, NoApiKeyError,
  encryptKey, decryptKey, keyHint,
  getUserKey, requireUserKey, saveUserKey, deleteUserKey, listUserKeys,
  resolveKey, resolveOpenAIKey, validateProviderKey, clearCache,
};
