/**
 * Authenticated proxy to the OpenAI Responses API for browser clients.
 * The OpenAI key never leaves the server: it is the CALLER's own key (BYOK, saved via api-keys), 402 NO_API_KEY without one.
 *
 * POST body:
 *  {
 *    task?: 'sdr'|'research'|'analysis'|'summary'|'communication'|...,   // picks model tier
 *    tier?: 'default'|'thinking'|'fast'|'pro',
 *    instructions?: string,
 *    input: string | Array<{ role, content } | { type:'function_call_output', call_id, output }>,
 *    webSearch?: boolean | { searchContextSize?, allowedDomains?, userLocation? },
 *    functions?: Array<{ name, description, parameters, strict? }>,
 *    jsonSchema?: { name, schema, strict? },
 *    maxOutputTokens?: number,
 *  }
 *
 * Hardening: per-user daily quota (see _quota.js), allowlisted task/tier, ~200 KB text input cap (inline
 * base64 files/images are capped separately), maxOutputTokens <= 16000, `previousResponseId` is ignored (a client
 * could otherwise chain onto another tenant's stored response), and upstream errors are never echoed.
 */

const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { createResponse } = require('./_responses');
const { aiError } = require('./_errors');

// Text input is capped at ~200 KB. Inline base64 files/images (document summarizer) have their own larger cap
// because Netlify sync functions accept ~6MB bodies; product-intelligence is the dedicated document endpoint.
const MAX_INPUT_CHARS = 200000;
const MAX_INLINE_BINARY_CHARS = 5500000;
const MAX_OUTPUT_TOKENS = 16000;
const TASKS = new Set([
  'sdr', 'ae', 'autopilot', 'research', 'analysis', 'deep_reasoning', 'analytics',
  'heavy_analytics', 'summary', 'ui-helper', 'fast', 'quick', 'email', 'communication',
]);
const TIER_NAMES = new Set(['default', 'thinking', 'fast', 'pro']);

/** Splits the input size into text characters and inline base64 payload characters (data: URLs). */
function measureInput(input) {
  let textChars = 0;
  let binaryChars = 0;
  const visit = (v) => {
    if (typeof v === 'string') {
      if (v.startsWith('data:') && v.length > 1000) binaryChars += v.length; else textChars += v.length;
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  visit(input);
  return { textChars, binaryChars };
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  const { task, tier, instructions, input, webSearch, functions, jsonSchema, maxOutputTokens } = body;

  if (input === undefined || input === null || (typeof input === 'string' && !input.trim())) {
    return errorResponse(400, 'input is required');
  }
  if (typeof input !== 'string' && !Array.isArray(input)) {
    return errorResponse(400, 'input must be a string or an array of items');
  }
  if (instructions && typeof instructions !== 'string') return errorResponse(400, 'instructions must be a string');
  const { textChars, binaryChars } = measureInput(input);
  if (textChars + (instructions || '').length > MAX_INPUT_CHARS || binaryChars > MAX_INLINE_BINARY_CHARS) {
    return errorResponse(413, 'Input too large');
  }
  if (jsonSchema && JSON.stringify(jsonSchema).length > 50000) return errorResponse(413, 'jsonSchema too large');
  if (task && !TASKS.has(task)) return errorResponse(400, 'Unknown task');
  if (tier && !TIER_NAMES.has(tier)) return errorResponse(400, 'Unknown tier');

  const tools = [];
  if (webSearch) {
    const ws = { type: 'web_search' };
    if (typeof webSearch === 'object') {
      if (['low', 'medium', 'high'].includes(webSearch.searchContextSize)) {
        ws.search_context_size = webSearch.searchContextSize;
      }
      if (Array.isArray(webSearch.allowedDomains) && webSearch.allowedDomains.length) {
        ws.filters = { allowed_domains: webSearch.allowedDomains.slice(0, 20).map(String) };
      }
      if (webSearch.userLocation && typeof webSearch.userLocation === 'object') {
        ws.user_location = { type: 'approximate', ...webSearch.userLocation };
      }
    }
    tools.push(ws);
  }
  if (Array.isArray(functions)) {
    for (const f of functions.slice(0, 20)) {
      if (!f || typeof f.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(f.name)) {
        return errorResponse(400, 'Invalid function tool name');
      }
      tools.push({
        type: 'function',
        name: f.name,
        description: String(f.description || ''),
        parameters: f.parameters || { type: 'object', properties: {}, additionalProperties: false },
        strict: f.strict === true,
      });
    }
  }

  if (jsonSchema && (!jsonSchema.schema || typeof jsonSchema.schema !== 'object')) {
    return errorResponse(400, 'jsonSchema.schema must be an object');
  }

  try {
    const result = await createResponse({
      userId: user.id, // BYOK: the caller's own OpenAI key
      task: task || undefined,
      tier: tier || undefined,
      instructions,
      input,
      tools,
      jsonSchema,
      maxOutputTokens: Math.min(Number(maxOutputTokens) || 8000, MAX_OUTPUT_TOKENS),
    });
    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(result) };
  } catch (err) {
    return aiError('ai-respond', err);
  }
});
