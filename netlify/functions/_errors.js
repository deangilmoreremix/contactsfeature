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
 * serverError('fn-name', err, { status = 500, message = 'Request failed', meta })
 * Never includes err.message in the response body.
 */
function serverError(fnName, err, opts = {}) {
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

module.exports = { serverError, aiError, reportError, failure, badRequest };
