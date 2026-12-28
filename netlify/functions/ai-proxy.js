/**
 * ai-proxy: authenticated server-side gateway to the OpenAI API for browser code.
 *
 * Browser code must never hold an OpenAI key (CLAUDE.md). Services call this
 * function with the Supabase session token; the call is made with the signed-in user's own
 * (BYOK) key, resolved server-side by withAiAuth. The key never reaches the browser.
 *
 * Body: { api: 'responses' | 'chat', payload: <OpenAI request body> }
 * The upstream status and JSON are returned unchanged so callers can keep
 * treating the result like a normal OpenAI response.
 */
const { withAiAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { currentAi } = require('./_userKey');
const { MODEL_CONFIG } = require('./_openaiClient');
const { createLogger } = require('./_logger');
const { applyResponsesModel, applyChatModel } = require('./_modelMap');

const log = createLogger('ai-proxy');

const ENDPOINTS = {
  responses: 'https://api.openai.com/v1/responses',
  chat: 'https://api.openai.com/v1/chat/completions',
};

const MAX_OUTPUT_TOKENS = 4000;
const ALLOWED_TOOL_TYPES = new Set(['web_search', 'web_search_preview']);
const MAX_FUNCTION_TOOLS = 25;
const FUNCTION_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Function tools only declare a schema; the model returns a call and the client
 * decides what to run, so nothing executes server-side. Accept both the chat
 * ({type, function:{name}}) and responses ({type, name}) shapes. Server-side tool
 * types (code_interpreter, file_search, mcp, ...) are still dropped.
 */
function isAllowedTool(t) {
  if (!t || typeof t !== 'object') return false;
  if (ALLOWED_TOOL_TYPES.has(t.type)) return true;
  if (t.type !== 'function') return false;
  const name = t.function && typeof t.function === 'object' ? t.function.name : t.name;
  return typeof name === 'string' && FUNCTION_NAME_RE.test(name);
}

function allowedModels() {
  return new Set([
    MODEL_CONFIG.default,
    MODEL_CONFIG.thinking,
    MODEL_CONFIG.fast,
    MODEL_CONFIG.pro,
    'gpt-5.2',
    'gpt-5.2-thinking',
    'gpt-5.2-instant',
    'gpt-5.2-pro',
  ]);
}

/** Build the upstream request body from the untrusted client payload. */
function sanitizePayload(api, payload, userModel) {
  const out = { ...payload };

  // Only GPT-5.2 models; anything else (legacy gpt-4o, gpt-4, ...) falls back to the default.
  if (!out.model || !allowedModels().has(out.model)) out.model = userModel || MODEL_CONFIG.default;

  // SmartCRM tier names (gpt-5.2-thinking / -instant) are not API model ids.
  if (api === 'responses') applyResponsesModel(out);
  else applyChatModel(out);

  // GPT-5.x reasoning models reject sampling parameters.
  delete out.temperature;
  delete out.top_p;
  delete out.presence_penalty;
  delete out.frequency_penalty;

  // Never stream through the proxy (Lambda responses are buffered).
  delete out.stream;

  const requested = Number(out.max_output_tokens ?? out.max_completion_tokens ?? out.max_tokens);
  const cap = Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_OUTPUT_TOKENS) : 2000;
  delete out.max_tokens;
  delete out.max_output_tokens;
  delete out.max_completion_tokens;
  if (api === 'responses') out.max_output_tokens = cap;
  else out.max_completion_tokens = cap;

  if (Array.isArray(out.tools)) {
    let functionTools = 0;
    out.tools = out.tools.filter((t) => {
      if (!isAllowedTool(t)) return false;
      if (t.type === 'function') return ++functionTools <= MAX_FUNCTION_TOOLS;
      return true;
    });
    if (out.tools.length === 0) delete out.tools;
  }

  return out;
}

const handler = async (event, user) => {
  const { apiKey, model: userModel } = currentAi();

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  const { api, payload } = body;
  if (!ENDPOINTS[api]) return errorResponse(400, "api must be 'responses' or 'chat'");
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return errorResponse(400, 'payload object is required');
  }

  const upstreamBody = sanitizePayload(api, payload, userModel);

  try {
    const upstream = await fetch(ENDPOINTS[api], {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(upstreamBody),
    });
    if (upstream.status === 401) {
      return {
        statusCode: 428,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          error: 'Your OpenAI API key was rejected. Check it in Settings.',
          code: 'ai_key_required',
        }),
      };
    }
    const text = await upstream.text();
    if (!upstream.ok) {
      log.error('OpenAI request failed', { userId: user.id, api, status: upstream.status });
    }
    return { statusCode: upstream.status, headers: CORS_HEADERS, body: text };
  } catch (error) {
    log.error('ai-proxy upstream error', { userId: user.id, api, error: error.message });
    return errorResponse(502, 'AI provider request failed');
  }
};

exports.handler = withAiAuth(handler);
exports.sanitizePayload = sanitizePayload;
