/**
 * ai-proxy: authenticated server-side gateway to the OpenAI API for browser code.
 *
 * Browser code must never hold an OpenAI key (CLAUDE.md). Services call this
 * function with the Supabase session token; the key stays in OPENAI_API_KEY.
 *
 * Body: { api: 'responses' | 'chat', payload: <OpenAI request body> }
 * The upstream status and JSON are returned unchanged so callers can keep
 * treating the result like a normal OpenAI response.
 */
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { MODEL_CONFIG } = require('./_openaiClient');
const { createLogger } = require('./_logger');

const log = createLogger('ai-proxy');

const ENDPOINTS = {
  responses: 'https://api.openai.com/v1/responses',
  chat: 'https://api.openai.com/v1/chat/completions',
};

const MAX_OUTPUT_TOKENS = 4000;
const ALLOWED_TOOL_TYPES = new Set(['web_search', 'web_search_preview']);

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
function sanitizePayload(api, payload) {
  const out = { ...payload };

  // Only GPT-5.2 models; anything else (legacy gpt-4o, gpt-4, ...) falls back to the default.
  if (!out.model || !allowedModels().has(out.model)) out.model = MODEL_CONFIG.default;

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
    out.tools = out.tools.filter((t) => t && ALLOWED_TOOL_TYPES.has(t.type));
    if (out.tools.length === 0) delete out.tools;
  }

  return out;
}

const handler = async (event, user) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return errorResponse(500, 'AI service is not configured');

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

  const upstreamBody = sanitizePayload(api, payload);

  try {
    const upstream = await fetch(ENDPOINTS[api], {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(upstreamBody),
    });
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

exports.handler = withAuth(handler);
exports.sanitizePayload = sanitizePayload;
