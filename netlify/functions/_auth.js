const { getUserClient } = require('./_supabaseClient');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Content-Type': 'application/json',
};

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

function withAuth(handler, opts = {}) {
  return async (event) => {
    if (event.httpMethod === 'OPTIONS') {
      return { statusCode: 200, headers: CORS_HEADERS, body: '' };
    }

    if (event.httpMethod !== 'POST') {
      return errorResponse(405, 'Method not allowed');
    }

    const { user, error } = await authenticateRequest(event);
    if (error) return error;

    if (!opts.ai) return handler(event, user);

    // BYOK: resolve the caller's own OpenAI key up front so a missing key returns a clear 428
    // before any handler logic runs. Handlers read it through currentAi().
    const { getUserAi, runWithAi, AiKeyRequiredError } = require('./_userKey');
    let ai;
    try {
      ai = await getUserAi(user.id);
    } catch (err) {
      if (err instanceof AiKeyRequiredError) {
        return {
          statusCode: 428,
          headers: CORS_HEADERS,
          body: JSON.stringify({ error: err.publicMessage, code: err.code }),
        };
      }
      console.error('AI settings lookup failed', err && err.message);
      return errorResponse(500, 'Could not load AI settings');
    }
    return runWithAi(ai, () => handler(event, user));
  };
}

/** withAuth for functions that call OpenAI with the user's own key. */
const withAiAuth = (handler) => withAuth(handler, { ai: true });

module.exports = { authenticateRequest, withAuth, withAiAuth, CORS_HEADERS, errorResponse };
