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
  // A request that already used its whole timeout cannot be repeated inside a 60s function limit.
  const retryOnTimeout = config.retryOnTimeout ?? true;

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

      const timedOut = err.name === 'AbortError';
      if (timedOut) {
        lastError = new Error(`Request timed out after ${timeoutMs}ms`);
      }

      if (timedOut && !retryOnTimeout) break;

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

async function callOpenAI(messages, config = {}) {
  const { apiKey, model: userModel } = require('./_userKey').currentAi();

  const model = config.model || userModel || process.env.SMARTCRM_MODEL || 'gpt-5.2';
  // GPT-5.x reasoning models reject temperature/top_p and `max_tokens`; reasoning tokens also
  // count against the cap. Keep a floor for the answer and, when reasoning is on, add headroom for
  // the thinking itself: measured live, a 2,000 cap at effort "medium" was spent entirely on
  // reasoning and returned an empty / cut-off answer.
  const { effort } = require('./_modelMap').resolveApiModel(model);
  const reasoningHeadroom = effort && effort !== 'none' ? 3000 : 0;
  const maxTokens = Math.min(Math.max(Number(config.maxTokens) || 1000, 2000) + reasoningHeadroom, 8000);

  const response = await fetchWithRetry(
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        require('./_modelMap').applyChatModel({
          model,
          messages,
          max_completion_tokens: maxTokens,
          // These agents return structured JSON; "medium" reasoning measured 30s+ and exhausted the
          // output budget, so cap the chat path at "low" (plain models keep their default).
          ...(effort && effort !== 'none' ? { reasoning_effort: 'low' } : {}),
        })
      ),
    },
    { maxRetries: 2, timeoutMs: 45000, baseDelayMs: 2000, retryOnTimeout: false }
  );

  if (response.status === 401) {
    const { AiKeyRequiredError } = require('./_userKey');
    throw new AiKeyRequiredError('Your OpenAI API key was rejected. Check it in Settings.');
  }
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`OpenAI API error ${response.status}: ${errText.substring(0, 200)}`);
  }

  const data = await response.json();
  const choice = data.choices?.[0];
  if (choice?.finish_reason === 'length') {
    // Never hand a cut-off answer to a JSON parser or show it as a finished result.
    throw new Error('The AI response was cut off before it finished. Try again.');
  }
  return choice?.message?.content || '';
}

function parseJSONResponse(content, fallback) {
  try {
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    return JSON.parse(jsonMatch ? jsonMatch[0] : content);
  } catch {
    return fallback;
  }
}

module.exports = { fetchWithRetry, fetchWithTimeout, callOpenAI, parseJSONResponse };
