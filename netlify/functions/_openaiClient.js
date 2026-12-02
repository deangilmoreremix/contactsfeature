/**
 * OpenAI Responses API client used by the SDR / email / insight functions.
 * Thin wrapper over ./_responses.js so every function shares one correct implementation.
 *
 * Callers may still pass `temperature` / `maxTokens` / legacy model names
 * (e.g. "gpt-5.2-thinking"); they are translated to valid Responses API params:
 *   - temperature is dropped (not supported on reasoning models)
 *   - maxTokens -> max_output_tokens (with headroom for reasoning tokens)
 *   - legacy tier-style names -> the configured tier model + reasoning effort
 */

const { TIERS, resolveTier, createRawResponse, extractText, resolveOpenAIKey, providerHttpError } = require('./_responses');

const MODEL_CONFIG = {
  default: TIERS.default.model,
  thinking: TIERS.thinking.model,
  fast: TIERS.fast.model,
  pro: TIERS.pro.model,
};

const LEGACY_TIER_NAMES = {
  'gpt-5.2': 'default',
  'gpt-5.1': 'default',
  'gpt-5.2-thinking': 'thinking',
  'gpt-5.1-thinking': 'thinking',
  'gpt-5.2-instant': 'fast',
  'gpt-5.1-instant': 'fast',
  'gpt-5.2-pro': 'pro',
};

// Reasoning tokens count against max_output_tokens, so leave room for them.
const REASONING_HEADROOM = 8000;

function buildOptions({ instructions, input, model, tier, maxTokens, tools, jsonSchema, userId, apiKey }) {
  const legacyTier = model && LEGACY_TIER_NAMES[model];
  const opts = { instructions, input, tools, jsonSchema, userId, apiKey };
  if (legacyTier) opts.tier = legacyTier;
  else if (model) opts.model = model;
  else opts.tier = tier || 'default';
  if (maxTokens) opts.maxOutputTokens = maxTokens + REASONING_HEADROOM;
  return opts;
}

/**
 * Streaming generator over the Responses API SSE stream.
 * Yields { type: 'token', token } | { type: 'complete', content } | { type: 'error', error }
 */
async function* createStreamingResponse(params) {
  // BYOK: the user's own key (params.userId / params.apiKey). Throws NoApiKeyError (402) when there is none.
  const apiKey = await resolveOpenAIKey(params);

  const opts = buildOptions(params);
  const tierCfg = resolveTier(opts.tier || 'default');
  const body = {
    model: opts.model || tierCfg.model,
    input: opts.input,
    reasoning: { effort: tierCfg.effort },
    store: false,
    stream: true,
  };
  if (tierCfg.mode && !opts.model) body.reasoning.mode = tierCfg.mode;
  if (opts.instructions) body.instructions = opts.instructions;
  if (opts.maxOutputTokens) body.max_output_tokens = opts.maxOutputTokens;
  if (opts.tools && opts.tools.length) body.tools = opts.tools;

  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });

  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    const err = providerHttpError(res, data); // records 401 / insufficient_quota for the 402 mapping
    yield { type: 'error', error: { message: err.message, status: res.status, ...(res.status === 401 ? { code: 'INVALID_API_KEY', provider: 'openai' } : {}), ...(err.upstreamCode === 'insufficient_quota' ? { code: 'PROVIDER_QUOTA', provider: 'openai' } : {}) } };
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let completed = false;

  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
      if (!dataLine) continue;
      const payload = dataLine.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let event;
      try { event = JSON.parse(payload); } catch { continue; }

      if (event.type === 'response.output_text.delta') {
        full += event.delta;
        yield { type: 'token', token: event.delta };
      } else if (event.type === 'response.completed') {
        completed = true;
        yield { type: 'complete', content: extractText(event.response) || full };
      } else if (event.type === 'response.incomplete') {
        yield { type: 'error', error: { message: 'Response incomplete (token limit). Increase maxTokens.' } };
        return;
      } else if (event.type === 'response.failed' || event.type === 'error') {
        yield { type: 'error', error: { message: 'AI provider request failed' } };
        return;
      }
    }
  }

  if (!completed) yield { type: 'complete', content: full };
}

/** Non-streaming; returns the response text. */
async function createResponse(params) {
  const response = await createRawResponse(buildOptions(params));
  if (response.status === 'incomplete') {
    throw new Error('Response incomplete (token limit). Increase maxTokens.');
  }
  return extractText(response);
}

/** Task name -> model id (kept for existing callers). */
function getModelForTask(taskType) {
  return resolveTier(taskType).model;
}

module.exports = {
  MODEL_CONFIG,
  createStreamingResponse,
  createResponse,
  getModelForTask,
};
