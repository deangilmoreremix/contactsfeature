/**
 * Generic error responses: the client gets a stable message plus a correlation id,
 * the upstream/database detail goes to the (redacting) logger only.
 */
const { createLogger, generateCorrelationId } = require('./_logger');

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Content-Type': 'application/json',
};


/**
 * BYOK provider problems (the user's own key): missing -> NO_API_KEY, rejected (upstream 401) -> INVALID_API_KEY,
 * out of credit (upstream 429 insufficient_quota) -> PROVIDER_QUOTA. All answer HTTP 402 with { error, code, provider }
 * so the client can send the user to Settings. Returns the classification or null for any other error.
 */
const PROVIDER_LABEL = { openai: 'OpenAI', elevenlabs: 'ElevenLabs' };
function classifyProviderError(err) {
  if (!err) return null;
  const provider = err.provider || 'openai';
  const label = PROVIDER_LABEL[provider] || 'AI provider';
  if (err.code === 'NO_API_KEY') {
    return { code: 'NO_API_KEY', provider, error: `Add your ${label} API key in Settings to use this feature.` };
  }
  if (err.provider && err.statusCode === 401) {
    return { code: 'INVALID_API_KEY', provider, error: `Your ${label} API key was rejected. Update it in Settings.` };
  }
  if (err.provider && err.statusCode === 429 && (err.upstreamCode === 'insufficient_quota' || err.upstreamCode === 'quota_exceeded')) {
    return { code: 'PROVIDER_QUOTA', provider, error: `Your ${label} account has no remaining quota.` };
  }
  return null;
}

/** A ready 402 response for a BYOK problem, or null when `err` is not one. */
function byokResponse(err) {
  const info = classifyProviderError(err);
  if (!info) return null;
  return { statusCode: 402, headers: HEADERS, body: JSON.stringify({ error: info.error, code: info.code, provider: info.provider }) };
}

/**
 * serverError('fn-name', err, { status = 500, message = 'Request failed', meta })
 * Never includes err.message in the response body.
 */
function serverError(fnName, err, opts = {}) {
  const byok = byokResponse(err);
  if (byok) return byok;
  const correlationId = generateCorrelationId();
  const status = opts.status || 500;
  const message = opts.message || 'Request failed. Please try again.';
  try {
    createLogger(fnName).error(message, {
      correlationId,
      detail: err && err.message ? String(err.message).slice(0, 500) : undefined,
      upstreamStatus: err && err.statusCode,
      ...(opts.meta || {}),
    });
  } catch { /* logging must never break the response */ }
  return { statusCode: status, headers: HEADERS, body: JSON.stringify({ error: message, correlationId }) };
}

/** Logs the detail server-side and returns only a correlation id for the client response. */
function reportError(fnName, err, opts = {}) {
  const correlationId = generateCorrelationId();
  try {
    createLogger(fnName).error(opts.message || 'Request failed', {
      correlationId,
      detail: err && err.message ? String(err.message).slice(0, 500) : undefined,
      upstreamStatus: err && err.statusCode,
      ...(opts.meta || {}),
    });
  } catch { /* never break the response */ }
  return correlationId;
}

/** Maps an AI-provider error to a safe status (upstream 4xx/5xx are not echoed) with a generic message. */
function aiError(fnName, err, opts = {}) {
  const upstream = err && err.statusCode;
  const byok = byokResponse(err);
  if (byok) return byok;
  let status = upstream ? 502 : 500;
  let message = opts.message || 'The AI request failed. Please try again.';
  if (upstream === 429) { status = 429; message = 'The AI service is busy. Please try again shortly.'; }
  return serverError(fnName, err, { status, message });
}

/**
 * Catch-all for handlers: intentional 4xx errors (validation / access errors that carry a statusCode and a
 * message written by us) keep their message; everything else (5xx, database, provider) becomes a generic message
 * with a correlation id. 401/403 from upstream are mapped to 502 so the browser does not treat them as a login problem.
 */
function failure(fnName, err, message, status) {
  const byok = byokResponse(err);
  if (byok) return byok;
  let st = status || (err && err.statusCode) || 500;
  if (st === 401 || st === 403) st = 502;
  if (st >= 400 && st < 500 && err && err.message && !err.upstream) {
    return { statusCode: st, headers: HEADERS, body: JSON.stringify({ error: String(err.message).slice(0, 300) }) };
  }
  return serverError(fnName, err, { status: st >= 500 ? st : 500, message: message || 'Request failed. Please try again.' });
}

/** An Error that carries a 400 status: intentional validation messages are returned to the client by `failure`. */
function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

module.exports = { serverError, aiError, reportError, failure, badRequest, classifyProviderError, byokResponse };
