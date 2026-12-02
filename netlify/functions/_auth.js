const { getUserClient } = require('./_supabaseClient');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Content-Type': 'application/json',
};

/**
 * CORS headers for a request. FUNCTION_ALLOW_ORIGINS (comma separated origins) restricts browser access;
 * when it is unset the headers fall back to '*' (development default).
 */
function corsHeaders(event) {
  const allow = (process.env.FUNCTION_ALLOW_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allow.length === 0) return { ...CORS_HEADERS };
  const h = event && event.headers ? event.headers : {};
  const origin = h.origin || h.Origin;
  const headers = { ...CORS_HEADERS, Vary: 'Origin' };
  if (origin && allow.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  else headers['Access-Control-Allow-Origin'] = allow[0];
  return headers;
}

function withCors(event, response) {
  if (!response || typeof response !== 'object') return response;
  // Only the CORS keys are overwritten; Content-Type (e.g. text/event-stream) and other headers are kept.
  return { ...response, headers: { ...(response.headers || {}), ...corsHeaders(event), ...(response.headers && response.headers['Content-Type'] ? { 'Content-Type': response.headers['Content-Type'] } : {}) } };
}

function errorResponse(statusCode, message) {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify({ error: message }),
  };
}

async function authenticateRequest(event) {
  const authHeader = event.headers?.authorization || event.headers?.Authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { user: null, error: errorResponse(401, 'Missing or invalid Authorization header') };
  }

  try {
    const userClient = getUserClient(authHeader);
    const { data: { user }, error } = await userClient.auth.getUser();

    if (error || !user) {
      return { user: null, error: errorResponse(401, 'Invalid or expired token') };
    }

    return { user, error: null };
  } catch {
    return { user: null, error: errorResponse(401, 'Authentication failed') };
  }
}

function withAuth(handler) {
  return async (event) => {
    if (event.httpMethod === 'OPTIONS') {
      return withCors(event, { statusCode: 200, body: '' });
    }

    if (event.httpMethod !== 'POST') {
      return withCors(event, errorResponse(405, 'Method not allowed'));
    }

    const { user, error } = await authenticateRequest(event);
    if (error) return withCors(event, error);

    // Every response (including early returns and uncaught errors) carries the CORS headers for this origin.
    const { runWithRequestContext, getProviderError } = require('./_requestContext');
    return runWithRequestContext(async () => {
      try {
        const response = await handler(event, user);
        // A handler that swallowed a BYOK key problem into a generic failure still reports it as a 402.
        if (response && response.statusCode >= 400) {
          const { byokResponse } = require('./_errors');
          const byok = byokResponse(getProviderError());
          if (byok) return withCors(event, byok);
        }
        return withCors(event, response);
      } catch (err) {
        const { serverError } = require('./_errors');
        return withCors(event, serverError('withAuth', err));
      }
    });
  };
}

module.exports = { authenticateRequest, withAuth, CORS_HEADERS, corsHeaders, withCors, errorResponse };
