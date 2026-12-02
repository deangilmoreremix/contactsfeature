/**
 * Per-user daily quota, OPTIONAL. This is a BYOK app (users spend their own provider credits), so quota
 * enforcement is OFF unless env AI_QUOTA_ENABLED === 'true'. When it is off the RPC is never called, so the
 * functions work without the quota migration. When it is on the behavior is fail-closed (see below).
 *
 * withQuota also runs the BYOK pre-flight: before any quota is spent, a request that needs an AI provider key
 * answers 402 { code: 'NO_API_KEY', provider } when the user has not saved one (see _userKeys.js).
 *
 * consumeQuota(userId, cost) calls the SQL function consume_ai_quota_for(p_user, p_limit) (atomic upsert +
 * limit check, EXECUTE granted to service_role only) `cost` times. Fails closed: if the quota store cannot be
 * reached the request is refused (503) rather than served for free.
 *
 * Env: AI_DAILY_QUOTA (default 500 calls per user per UTC day).
 */
const { withAuth, errorResponse } = require('./_auth');
const { parseEventBody, isDemoRequest } = require('./_demo');

const DEFAULT_DAILY_QUOTA = 500;

/** Quota is enforced only when AI_QUOTA_ENABLED === 'true' (default off). */
function quotaEnabled() {
  return process.env.AI_QUOTA_ENABLED === 'true';
}

function dailyLimit() {
  const n = Number(process.env.AI_DAILY_QUOTA);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_QUOTA;
}

/** Returns { ok: true } | { ok: false, reason: 'exceeded' | 'unavailable' } */
async function consumeQuota(userId, cost = 1) {
  if (!quotaEnabled()) return { ok: true, skipped: true };
  if (!userId) return { ok: false, reason: 'unavailable' };
  const { supabase } = require('./_supabaseClient');
  const units = Math.max(1, Math.min(Math.floor(cost) || 1, 10));
  try {
    for (let i = 0; i < units; i++) {
      const { data, error } = await supabase.rpc('consume_ai_quota_for', { p_user: userId, p_limit: dailyLimit() });
      if (error) return { ok: false, reason: 'unavailable' };
      if (data !== true) return { ok: false, reason: 'exceeded' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

function quotaResponse(result) {
  if (result.reason === 'exceeded') return errorResponse(429, 'Daily AI usage limit reached. Please try again tomorrow.');
  return errorResponse(503, 'Usage limits are temporarily unavailable. Please try again shortly.');
}

/**
 * withQuota(handler, { cost, free, keys }) wraps an authenticated handler (event, user). Demo requests consume nothing.
 * cost: number | (body) => number; free: (body) => boolean for non-AI actions (list/save/cancel...) of a function.
 * keys: provider list (any one is enough) the request needs a saved key for, default ['openai'];
 *       or (body) => list | null (null = this request needs no provider key).
 */
function withQuota(handler, opts = {}) {
  return async (event, user) => {
    const body = parseEventBody ? parseEventBody(event) : {};
    const isFree = typeof opts.free === 'function' && opts.free(body || {});
    if (!isDemoRequest(body || {}) && !isFree) {
      const providers = typeof opts.keys === 'function' ? opts.keys(body || {}) : (opts.keys || ['openai']);
      if (providers && providers.length) {
        const missing = await missingKey(user.id, providers);
        if (missing) return missing;
      }
      const cost = typeof opts.cost === 'function' ? opts.cost(body || {}) : (opts.cost || 1);
      const q = await consumeQuota(user.id, cost);
      if (!q.ok) return quotaResponse(q);
    }
    return handler(event, user);
  };
}

/** BYOK pre-flight: a 402 response when the user has none of the providers' keys, else null. */
async function missingKey(userId, providers) {
  const { resolveKey } = require('./_userKeys');
  const { noteProviderError } = require('./_requestContext');
  const { byokResponse, serverError } = require('./_errors');
  let lastError;
  for (const provider of providers) {
    try { await resolveKey(provider, { userId }); return null; } catch (e) { lastError = e; }
  }
  noteProviderError(lastError);
  return byokResponse(lastError) || serverError('quota-preflight', lastError, { status: (lastError && lastError.statusCode) || 500 });
}

/** withAuth + quota in one call: exports.handler = withAuthQuota(async (event, user) => {...}) */
function withAuthQuota(handler, opts) {
  return withAuth(withQuota(handler, opts));
}

module.exports = { consumeQuota, withQuota, withAuthQuota, dailyLimit, quotaEnabled, missingKey };
