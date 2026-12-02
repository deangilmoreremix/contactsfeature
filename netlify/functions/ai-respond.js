/**
 * Authenticated proxy to the OpenAI Responses API for browser clients.
 * The OpenAI key never leaves the server.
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
 *    previousResponseId?: string
 *  }
 */

const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { createResponse } = require('./_responses');

// Netlify sync functions accept ~6MB bodies; base64 PDFs/images are sent inline as input items.
const MAX_INPUT_CHARS = 5500000;
const MAX_OUTPUT_TOKENS = 32000;
const TASKS = new Set([
  'sdr', 'ae', 'autopilot', 'research', 'analysis', 'deep_reasoning', 'analytics',
  'heavy_analytics', 'summary', 'ui-helper', 'fast', 'quick', 'email', 'communication',
]);
const TIER_NAMES = new Set(['default', 'thinking', 'fast', 'pro']);

exports.handler = withAuth(async (event) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  const { task, tier, instructions, input, webSearch, functions, jsonSchema, maxOutputTokens, previousResponseId } = body;

  if (input === undefined || input === null || (typeof input === 'string' && !input.trim())) {
    return errorResponse(400, 'input is required');
  }
  if (typeof input !== 'string' && !Array.isArray(input)) {
    return errorResponse(400, 'input must be a string or an array of items');
  }
  if (JSON.stringify(input).length + (instructions || '').length > MAX_INPUT_CHARS) {
    return errorResponse(413, 'Input too large');
  }
  if (task && !TASKS.has(task)) return errorResponse(400, 'Unknown task');
  if (tier && !TIER_NAMES.has(tier)) return errorResponse(400, 'Unknown tier');
  if (instructions && typeof instructions !== 'string') return errorResponse(400, 'instructions must be a string');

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
      task: task || undefined,
      tier: tier || undefined,
      instructions,
      input,
      tools,
      jsonSchema,
      maxOutputTokens: Math.min(Number(maxOutputTokens) || 8000, MAX_OUTPUT_TOKENS),
      previousResponseId,
    });
    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(result) };
  } catch (err) {
    console.error('ai-respond error:', err.message);
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    return errorResponse(status === 401 ? 502 : status, err.message || 'AI request failed');
  }
});
