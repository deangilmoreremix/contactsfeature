/**
 * Per-user daily quota for anything that costs money (OpenAI, TTS, image generation).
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

function dailyLimit() {
  const n = Number(process.env.AI_DAILY_QUOTA);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_QUOTA;
}

/** Returns { ok: true } | { ok: false, reason: 'exceeded' | 'unavailable' } */
async function consumeQuota(userId, cost = 1) {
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
 * withQuota(handler, { cost }) wraps an authenticated handler (event, user). Demo requests consume nothing.
 * cost: number | (body) => number; free: (body) => boolean for non-AI actions (list/save/cancel...) of a function.
 */
function withQuota(handler, opts = {}) {
  return async (event, user) => {
    const body = parseEventBody ? parseEventBody(event) : {};
    const isFree = typeof opts.free === 'function' && opts.free(body || {});
    if (!isDemoRequest(body || {}) && !isFree) {
      const cost = typeof opts.cost === 'function' ? opts.cost(body || {}) : (opts.cost || 1);
      const q = await consumeQuota(user.id, cost);
      if (!q.ok) return quotaResponse(q);
    }
    return handler(event, user);
  };
}

/** withAuth + quota in one call: exports.handler = withAuthQuota(async (event, user) => {...}) */
function withAuthQuota(handler, opts) {
  return withAuth(withQuota(handler, opts));
}

module.exports = { consumeQuota, withQuota, withAuthQuota, dailyLimit };
