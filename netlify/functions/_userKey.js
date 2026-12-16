/**
 * BYOK key handling for Netlify functions.
 *
 * - encryptKey / decryptKey: AES-256-GCM, format `v1.<iv>.<tag>.<ct>` (base64url parts),
 *   user id bound as AAD so a ciphertext cannot be moved to another user.
 * - getUserAi(userId): load + decrypt the caller's OpenAI key and preferred model.
 *   Throws AiKeyRequiredError when the user has not added a key.
 *
 * KEY_ENCRYPTION_SECRET is 32 random bytes, base64 (openssl rand -base64 32).
 * The plaintext key must never be logged or returned to a client.
 */
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const aiContext = new AsyncLocalStorage();

const ALLOWED_MODELS = [
  'gpt-5.2',
  'gpt-5.2-thinking',
  'gpt-5.2-instant',
  'gpt-5.2-pro',
];

class AiKeyRequiredError extends Error {
  constructor(message = 'Add your OpenAI API key in Settings to use AI features') {
    super(message);
    this.name = 'AiKeyRequiredError';
    this.status = 428;
    this.publicMessage = message;
    this.code = 'ai_key_required';
  }
}

function secretKey() {
  const raw = process.env.KEY_ENCRYPTION_SECRET;
  if (!raw) throw new Error('KEY_ENCRYPTION_SECRET is not configured');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('KEY_ENCRYPTION_SECRET must be 32 bytes (base64)');
  return key;
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');

function encryptKey(plaintext, userId) {
  if (!plaintext || !userId) throw new Error('encryptKey requires a key and user id');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  cipher.setAAD(Buffer.from(String(userId), 'utf8'));
  const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v1', b64u(iv), b64u(cipher.getAuthTag()), b64u(ct)].join('.');
}

function decryptKey(ciphertext, userId) {
  const parts = String(ciphertext || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unsupported key format');
  const [, iv, tag, ct] = parts.map((p, i) => (i === 0 ? p : Buffer.from(p, 'base64url')));
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
  decipher.setAAD(Buffer.from(String(userId), 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

function defaultModel() {
  return process.env.SMARTCRM_MODEL || 'gpt-5.2';
}

/** Resolve the model to use: the user's preference if allowlisted, else the server default. */
function pickModel(preferred) {
  return preferred && ALLOWED_MODELS.includes(preferred) ? preferred : defaultModel();
}

/**
 * Load the caller's OpenAI key (service role read) and model.
 * `client` is injectable for tests; defaults to the service-role client.
 */
async function getUserAi(userId, client) {
  const db = client || require('./_supabaseClient').supabase;
  const { data: keyRow, error } = await db
    .from('user_ai_keys')
    .select('ciphertext')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error('Could not load AI settings');
  if (!keyRow || !keyRow.ciphertext) throw new AiKeyRequiredError();

  let apiKey;
  try {
    apiKey = decryptKey(keyRow.ciphertext, userId);
  } catch {
    throw new AiKeyRequiredError('Your saved OpenAI key could not be read. Please add it again in Settings.');
  }

  const { data: settings } = await db
    .from('user_ai_settings')
    .select('preferred_model')
    .eq('user_id', userId)
    .maybeSingle();

  return { apiKey, model: pickModel(settings && settings.preferred_model) };
}

/** Run fn with the caller's resolved { apiKey, model } available to currentAi(). */
function runWithAi(ai, fn) {
  return aiContext.run(ai, fn);
}

/** Set the AI context for the rest of the current async flow (for handlers that do their own auth). */
function enterAi(ai) {
  aiContext.enterWith(ai);
}

/** The caller's { apiKey, model } for this request. Only valid inside runWithAi / withAiAuth. */
function currentAi() {
  const ai = aiContext.getStore();
  if (!ai) throw new Error('AI context missing: wrap the handler in withAiAuth');
  return ai;
}

module.exports = {
  runWithAi,
  enterAi,
  currentAi,
  ALLOWED_MODELS,
  AiKeyRequiredError,
  encryptKey,
  decryptKey,
  getUserAi,
  pickModel,
};
