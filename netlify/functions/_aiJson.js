/**
 * Shared helper for authenticated Netlify AI functions.
 *
 * - Calls the OpenAI Responses API (GPT-5.x: no temperature, max_output_tokens).
 * - Returns parsed JSON or text; throws AiError with a safe, client-facing message.
 * - Never fabricates a result: if the model call fails the caller gets an error.
 */
const { DEFAULT_MODEL, THINKING_MODEL, getResponsesText, getResponsesJson } = require('./_responsesText');
const { CORS_HEADERS } = require('./_auth');
const { currentAi, AiKeyRequiredError } = require('./_userKey');

const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const MAX_BODY_BYTES = 200 * 1024;

class AiError extends Error {
  constructor(status, publicMessage, cause) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
    this.cause = cause;
  }
}

/** Parse the JSON request body with a size cap. Throws AiError(400). */
function parseBody(event) {
  const raw = event.body || '';
  if (raw.length > MAX_BODY_BYTES) throw new AiError(413, 'Request body too large');
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new AiError(400, 'Invalid JSON body');
  }
}

/** Trim and cap a user supplied string before it goes into a prompt. */
function clean(value, max = 500) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Reduce a contact object to a small, prompt-safe subset. */
function contactSummary(contact) {
  const c = contact && typeof contact === 'object' ? contact : {};
  const pick = (k, n) => clean(c[k], n);
  return {
    name: pick('name', 120) || [pick('firstName', 60), pick('lastName', 60)].filter(Boolean).join(' '),
    email: pick('email', 200),
    title: pick('title', 160),
    company: pick('company', 160),
    industry: pick('industry', 120),
    status: pick('status', 60),
    interestLevel: pick('interestLevel', 60),
    sources: pick('sources', 120),
    notes: pick('notes', 1500),
    tags: Array.isArray(c.tags) ? c.tags.slice(0, 20).map((t) => clean(t, 40)) : [],
  };
}

/**
 * Call the Responses API. Returns the raw payload.
 * opts: { instructions, input, model, maxOutputTokens, json (default true), tools }
 */
async function callResponses(opts) {
  const { apiKey, model: userModel } = currentAi();

  const payload = {
    model: opts.model || userModel || DEFAULT_MODEL,
    instructions: opts.instructions,
    input: opts.input,
    max_output_tokens: Math.min(Number(opts.maxOutputTokens) || 2000, 4000),
  };
  require('./_modelMap').applyResponsesModel(payload);
  if (opts.tools && opts.tools.length) payload.tools = opts.tools;
  // json_object mode cannot be combined with the web_search tool; callers that
  // use tools get JSON through the prompt and the tolerant parser instead.
  else if (opts.json !== false) {
    payload.text = { format: { type: 'json_object' } };
    payload.input = require('./_responsesText').jsonInput(payload.input);
  }

  let res;
  try {
    res = await fetch(RESPONSES_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new AiError(502, 'AI provider unreachable', err);
  }

  if (res.status === 401) {
    throw new AiKeyRequiredError('Your OpenAI API key was rejected. Check it in Settings.');
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error('OpenAI error', res.status, detail.slice(0, 500));
    throw new AiError(res.status === 429 ? 429 : 502, 'AI provider request failed');
  }
  return res.json();
}

/** Call the model and return parsed JSON. */
async function generateJson(opts) {
  const data = await callResponses({ ...opts, json: true });
  try {
    return getResponsesJson(data);
  } catch (err) {
    throw new AiError(502, 'AI returned an unreadable response', err);
  }
}

/** Call the model and return plain text. */
async function generateText(opts) {
  const data = await callResponses({ ...opts, json: false });
  const text = getResponsesText(data);
  if (!text) throw new AiError(502, 'AI returned an empty response');
  return text;
}

/** Collect URL citations from a Responses payload that used web_search. */
function getCitations(data) {
  const out = [];
  const seen = new Set();
  for (const item of (data && data.output) || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      for (const a of c.annotations || []) {
        if (a.type === 'url_citation' && a.url && !seen.has(a.url)) {
          seen.add(a.url);
          out.push({ url: a.url, title: a.title || a.url });
        }
      }
    }
  }
  return out;
}

const json = (statusCode, body) => ({ statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) });

/** Map any thrown error to a safe response (never leaks error.message of unknown errors). */
function errorResponse(err) {
  if (err instanceof AiKeyRequiredError) return json(428, { error: err.publicMessage, code: err.code });
  if (err instanceof AiError) return json(err.status, { error: err.publicMessage });
  console.error('Unhandled function error', err);
  return json(500, { error: 'Internal error' });
}

const num = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};
const strArr = (v, max = 10) =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max) : [];

module.exports = {
  AiError,
  DEFAULT_MODEL,
  THINKING_MODEL,
  parseBody,
  clean,
  contactSummary,
  callResponses,
  generateJson,
  generateText,
  getCitations,
  json,
  errorResponse,
  num,
  strArr,
};
