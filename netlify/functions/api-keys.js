/**
 * api-keys: manage the caller's own provider API keys (BYOK).
 *
 * POST { action: 'list' }                                   -> { keys: [{ provider, hint, updated_at }] }
 * POST { action: 'save', provider, apiKey }                 -> { saved: true, key: { provider, hint } }
 * POST { action: 'test', provider }                         -> { ok, message }   (uses the stored key)
 * POST { action: 'delete', provider }                       -> { deleted: true }
 *
 * `save` checks the format (20-300 chars, no whitespace, OpenAI keys start with 'sk-') AND verifies the key with the
 * provider; an invalid or unverifiable key is never stored. The key is encrypted at rest (see _userKeys.js) and is
 * never returned or logged. Not quota-counted. save/test are rate limited per user (best effort, in memory).
 */
const { withAuth, errorResponse } = require('./_auth');
const { serverError } = require('./_errors');
const { parseBody } = require('./_validation');
const keys = require('./_userKeys');

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Content-Type': 'application/json',
};
const json = (statusCode, body) => ({ statusCode, headers: HEADERS, body: JSON.stringify(body) });

const MAX_CHECKS_PER_HOUR = 20;
const WINDOW_MS = 60 * 60 * 1000;
const attempts = new Map(); // userId -> number[] (timestamps)

function rateLimited(userId) {
  const now = Date.now();
  const recent = (attempts.get(userId) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_CHECKS_PER_HOUR) { attempts.set(userId, recent); return true; }
  recent.push(now);
  attempts.set(userId, recent);
  if (attempts.size > 5000) attempts.clear(); // bound memory on a long-lived instance
  return false;
}

function formatError(provider, apiKey) {
  if (typeof apiKey !== 'string') return 'apiKey is required';
  if (/\s/.test(apiKey)) return 'The API key must not contain spaces or line breaks.';
  if (apiKey.length < 20 || apiKey.length > 300) return 'The API key looks the wrong length.';
  if (provider === 'openai' && !apiKey.startsWith('sk-')) return 'OpenAI API keys start with "sk-".';
  return null;
}

exports.handler = withAuth(async (event, user) => {
  const body = parseBody(event);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return errorResponse(400, 'Invalid JSON body');
  const { action } = body;
  const provider = body.provider;

  try {
    if (action === 'list') {
      return json(200, { keys: await keys.listUserKeys(user.id) });
    }
    if (!['save', 'test', 'delete'].includes(action)) return errorResponse(400, 'Unknown action');
    if (!keys.PROVIDERS.includes(provider)) return errorResponse(400, 'provider must be openai or elevenlabs');

    if (action === 'delete') {
      await keys.deleteUserKey(user.id, provider);
      return json(200, { deleted: true });
    }

    if (action === 'save') {
      const problem = formatError(provider, body.apiKey);
      if (problem) return errorResponse(400, problem);
      if (rateLimited(user.id)) return errorResponse(429, 'Too many attempts. Please try again later.');
      const check = await keys.validateProviderKey(provider, body.apiKey);
      if (!check.ok) return json(422, { saved: false, ok: false, error: check.message });
      const key = await keys.saveUserKey(user.id, provider, body.apiKey);
      return json(200, { saved: true, key: { provider: key.provider, hint: key.hint } });
    }

    // test
    if (rateLimited(user.id)) return errorResponse(429, 'Too many attempts. Please try again later.');
    const stored = await keys.getUserKey(user.id, provider);
    if (!stored) return json(200, { ok: false, message: 'No key saved for this provider.' });
    const check = await keys.validateProviderKey(provider, stored);
    return json(200, { ok: check.ok, message: check.message });
  } catch (err) {
    // Generic message only: the error can carry storage detail, and nothing here may ever include the key.
    return serverError('api-keys', err, { message: 'Could not update your API keys. Please try again.' });
  }
});
