const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 1000;

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchWithRetry(url, options = {}, config = {}) {
  const maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseDelayMs = config.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;

  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchWithTimeout(url, options, timeoutMs);

      if (response.ok) return response;

      if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < maxRetries) {
        const retryAfter = response.headers.get('retry-after');
        let delay;

        if (retryAfter && !isNaN(Number(retryAfter))) {
          delay = Number(retryAfter) * 1000;
        } else {
          delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 500;
        }

        await sleep(Math.min(delay, 30000));
        continue;
      }

      return response;
    } catch (err) {
      lastError = err;

      if (err.name === 'AbortError') {
        lastError = new Error(`Request timed out after ${timeoutMs}ms`);
      }

      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 500;
        await sleep(delay);
        continue;
      }
    }
  }

  throw lastError || new Error('Request failed after all retries');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Responses API call used by most agent functions.
 *
 * messages: string | [{ role: 'system'|'developer'|'user'|'assistant', content }]
 * config:   { userId | apiKey (BYOK: whose OpenAI key to use), model, tier, maxTokens, webSearch, jsonSchema, tools }
 *           `temperature` is accepted for backwards compatibility but ignored
 *           (not supported on reasoning models / the Responses API).
 * Returns the response text. Throws (with err.statusCode) on upstream failures.
 */
async function callOpenAI(messages, config = {}) {
  const { createResponse } = require('./_openaiClient');
  const { webSearchTool } = require('./_responses');

  const list = typeof messages === 'string' ? [{ role: 'user', content: messages }] : (messages || []);
  const instructions = list
    .filter((m) => m.role === 'system' || m.role === 'developer')
    .map((m) => m.content)
    .join('\n\n');
  const input = list
    .filter((m) => m.role !== 'system' && m.role !== 'developer')
    .map((m) => ({ role: m.role, content: m.content }));

  const tools = [...(config.tools || [])];
  if (config.webSearch) tools.push(webSearchTool(typeof config.webSearch === 'object' ? config.webSearch : {}));

  const params = {
    instructions: instructions || undefined,
    input: input.length ? input : '',
    model: config.model,
    tier: config.tier,
    maxTokens: config.maxTokens ?? 1000,
    tools,
    jsonSchema: config.jsonSchema,
    userId: config.userId,
    apiKey: config.apiKey,
  };

  const maxRetries = config.maxRetries ?? 1;
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await createResponse(params);
    } catch (err) {
      lastError = err;
      if (err.code === 'NO_API_KEY' || !RETRYABLE_STATUS_CODES.has(err.statusCode) || attempt >= maxRetries) break;
      await sleep(config.baseDelayMs ?? 1500);
    }
  }
  throw lastError;
}

function parseJSONResponse(content, fallback) {
  // Callers may opt in to a fallback only when it is legitimate: `null` (caller handles absence) or
  // a text-only object like { content } (free text is acceptable). Any other fallback would be
  // placeholder content presented as AI output, so unparseable output is an error instead.
  const textOnlyFallback = fallback && typeof fallback === 'object' && Object.keys(fallback).length === 1 && 'content' in fallback;
  const allowFallback = fallback === null || textOnlyFallback;
  try {
    if (typeof content !== 'string' || !content.trim()) throw new Error('empty');
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return JSON.parse(jsonMatch ? jsonMatch[0] : content);
  } catch {
    if (allowFallback) return fallback;
    const err = new Error('The AI response could not be parsed as JSON. Please try again.');
    err.statusCode = 502;
    throw err;
  }
}

module.exports = { fetchWithRetry, fetchWithTimeout, callOpenAI, parseJSONResponse };
