/**
 * Shared OpenAI Responses API helper (server-side only).
 *
 * - Uses fetch against POST /v1/responses (no SDK needed, works in Netlify functions).
 * - Model tiers = model id + reasoning effort. Override with SMARTCRM_* env vars.
 * - Never sends `temperature`/`max_tokens` (not valid for reasoning models / Responses API).
 * - Reads output by concatenating every `output_text` part, never `output[0]`.
 */

const { resolveKey } = require('./_userKeys');
const { noteProviderError } = require('./_requestContext');

const RESPONSES_URL = 'https://api.openai.com/v1/responses';

/**
 * BYOK: every call needs the key of the user it runs for. Pass `userId` (preferred; the authenticated user, or the
 * data owner for background flows) or an explicit `apiKey`. With neither, the platform OPENAI_API_KEY is used ONLY
 * when ALLOW_PLATFORM_KEY === 'true' (dev escape hatch); otherwise a NoApiKeyError (HTTP 402, NO_API_KEY) is thrown.
 */
async function resolveOpenAIKey(opts = {}) {
  try {
    return await resolveKey('openai', { userId: opts.userId, apiKey: opts.apiKey });
  } catch (e) {
    noteProviderError(e);
    throw e;
  }
}

/** Error for a non-2xx OpenAI reply. The raw upstream message stays on err.detail (server-side logging only). */
function providerHttpError(res, data) {
  const err = new Error(`AI provider error (${res.status})`);
  err.statusCode = res.status;
  err.provider = 'openai';
  const e = data && data.error;
  err.detail = e && e.message ? String(e.message).slice(0, 500) : undefined;
  err.upstreamCode = e && (e.code || e.type) ? String(e.code || e.type) : undefined;
  if (res.status === 401 || (res.status === 429 && err.upstreamCode === 'insufficient_quota')) noteProviderError(err);
  return err;
}

const TIERS = {
  default: {
    model: process.env.SMARTCRM_MODEL || 'gpt-6.2-astra',
    effort: process.env.SMARTCRM_EFFORT || 'medium',
  },
  thinking: {
    model: process.env.SMARTCRM_THINKING_MODEL || process.env.SMARTCRM_MODEL || 'gpt-6.2-astra',
    effort: process.env.SMARTCRM_THINKING_EFFORT || 'high',
  },
  fast: {
    model: process.env.SMARTCRM_FAST_MODEL || 'gpt-6-luna',
    effort: process.env.SMARTCRM_FAST_EFFORT || 'low',
  },
  pro: {
    model: process.env.SMARTCRM_PRO_MODEL || process.env.SMARTCRM_MODEL || 'gpt-6.2-astra',
    effort: process.env.SMARTCRM_PRO_EFFORT || 'high',
    mode: 'pro',
  },
};

const TASK_TIER = {
  sdr: 'thinking', ae: 'thinking', autopilot: 'thinking', research: 'thinking',
  analysis: 'thinking', deep_reasoning: 'thinking',
  analytics: 'pro', heavy_analytics: 'pro',
  summary: 'fast', 'ui-helper': 'fast', fast: 'fast', quick: 'fast', email: 'fast',
  communication: 'default',
};

function resolveTier(tierOrTask) {
  const name = TIERS[tierOrTask] ? tierOrTask : TASK_TIER[tierOrTask] || 'default';
  return { name, ...TIERS[name] };
}


/**
 * Make a JSON schema valid for OpenAI strict structured outputs:
 * every object gets additionalProperties:false and ALL properties listed as required.
 * Properties that were optional become nullable so the model can still say "unknown".
 */
function strictifySchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictifySchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = { ...schema };
  const isObject = out.type === 'object' || (Array.isArray(out.type) && out.type.includes('object')) || out.properties;
  if (out.items) out.items = strictifySchema(out.items);
  for (const key of ['anyOf', 'oneOf', 'allOf']) if (out[key]) out[key] = out[key].map(strictifySchema);
  if (isObject && out.properties) {
    const required = new Set(out.required || []);
    const props = {};
    for (const [name, value] of Object.entries(out.properties)) {
      let prop = strictifySchema(value);
      if (!required.has(name) && prop && typeof prop === 'object' && prop.type) {
        const types = Array.isArray(prop.type) ? prop.type : [prop.type];
        if (!types.includes('null')) prop = { ...prop, type: [...types, 'null'], ...(prop.enum ? { enum: [...prop.enum, null] } : {}) };
      }
      props[name] = prop;
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

/** Pull plain text out of a Responses API object. */
function extractText(response) {
  if (!response) return '';
  if (typeof response.output_text === 'string' && response.output_text) return response.output_text;
  const parts = [];
  for (const item of response.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
    }
  }
  return parts.join('');
}

/** Collect url_citation annotations and web_search_call sources. */
function extractCitations(response) {
  const citations = [];
  for (const item of (response && response.output) || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      for (const a of c.annotations || []) {
        if (a.type === 'url_citation') {
          citations.push({ url: a.url, title: a.title || a.url, startIndex: a.start_index, endIndex: a.end_index });
        }
      }
    }
  }
  return citations;
}

/** function_call items -> [{ callId, name, arguments(object) }] */
function extractFunctionCalls(response) {
  return ((response && response.output) || [])
    .filter((i) => i.type === 'function_call')
    .map((i) => {
      let args = {};
      try { args = JSON.parse(i.arguments || '{}'); } catch { /* keep {} */ }
      return { callId: i.call_id, name: i.name, arguments: args };
    });
}

/**
 * Low-level call. Returns the raw Responses API object.
 * opts: { userId | apiKey (BYOK, see resolveOpenAIKey), tier|task, model, effort, instructions, input, tools, toolChoice, jsonSchema,
 *         maxOutputTokens, previousResponseId, store, metadata, signal }
 */
async function createRawResponse(opts) {
  const apiKey = await resolveOpenAIKey(opts);

  const tier = resolveTier(opts.tier || opts.task || 'default');
  const body = {
    model: opts.model || tier.model,
    input: opts.input,
    reasoning: { effort: opts.effort || tier.effort },
    store: opts.store === true || !!opts.previousResponseId || !!opts.conversationId,
  };
  if (tier.mode && !opts.model) body.reasoning.mode = tier.mode;
  if (opts.instructions) body.instructions = opts.instructions;
  if (opts.tools && opts.tools.length) body.tools = opts.tools;
  if (opts.toolChoice) body.tool_choice = opts.toolChoice;
  if (opts.maxOutputTokens) body.max_output_tokens = opts.maxOutputTokens;
  if (opts.previousResponseId) body.previous_response_id = opts.previousResponseId;
  if (opts.conversationId) body.conversation = opts.conversationId;
  if (opts.metadata) body.metadata = opts.metadata;
  if (opts.jsonSchema) {
    body.text = {
      format: {
        type: 'json_schema',
        name: opts.jsonSchema.name || 'result',
        schema: opts.jsonSchema.strict !== false ? strictifySchema(opts.jsonSchema.schema) : opts.jsonSchema.schema,
        strict: opts.jsonSchema.strict !== false,
      },
    };
  }

  const res = await fetch(RESPONSES_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: opts.signal,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw providerHttpError(res, data); // never surface the raw upstream message to clients
  return data;
}

/** Create a server-side Conversation (replaces Assistants threads). Returns the `conv_...` id. */
async function createConversation(metadata, opts = {}) {
  const apiKey = await resolveOpenAIKey(opts);
  const res = await fetch('https://api.openai.com/v1/conversations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(metadata ? { metadata } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw providerHttpError(res, data);
  return data.id;
}

/** Delete a Conversation. Missing/expired conversations are not an error. */
async function deleteConversation(conversationId, opts = {}) {
  const apiKey = await resolveOpenAIKey(opts);
  const res = await fetch(`https://api.openai.com/v1/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok && res.status !== 404) {
    const data = await res.json().catch(() => ({}));
    throw providerHttpError(res, data);
  }
  return true;
}

/**
 * High-level call. Returns { text, json?, citations, functionCalls, responseId, model, usage, status }.
 * Throws if the response is incomplete or refused so callers never silently get empty text.
 */
async function createResponse(opts) {
  const response = await createRawResponse(opts);
  if (response.status === 'incomplete') {
    const reason = response.incomplete_details && response.incomplete_details.reason;
    const err = new Error(`Response incomplete${reason ? `: ${reason}` : ''}. Increase maxOutputTokens.`);
    err.statusCode = 502;
    throw err;
  }
  const text = extractText(response);
  const result = {
    text,
    citations: extractCitations(response),
    functionCalls: extractFunctionCalls(response),
    responseId: response.id,
    model: response.model,
    usage: response.usage,
    status: response.status,
  };
  if (opts.jsonSchema) {
    try { result.json = JSON.parse(text); } catch {
      const err = new Error('Model did not return valid JSON for the requested schema');
      err.statusCode = 502;
      throw err;
    }
  }
  return result;
}

/** Build a web_search tool entry (Responses API built-in tool). */
function webSearchTool(opts = {}) {
  const ws = { type: 'web_search' };
  if (['low', 'medium', 'high'].includes(opts.searchContextSize)) ws.search_context_size = opts.searchContextSize;
  if (Array.isArray(opts.allowedDomains) && opts.allowedDomains.length) {
    ws.filters = { allowed_domains: opts.allowedDomains.slice(0, 20).map(String) };
  }
  if (opts.userLocation && typeof opts.userLocation === 'object') {
    ws.user_location = { type: 'approximate', ...opts.userLocation };
  }
  return ws;
}

/** Convert OpenAI chat-style tool definitions ({type:'function', function:{...}}) to Responses format. */
function toResponsesTool(tool) {
  if (tool && tool.type === 'function' && tool.function) {
    const f = tool.function;
    return { type: 'function', name: f.name, description: f.description || '', parameters: f.parameters || { type: 'object', properties: {} }, strict: false };
  }
  return tool;
}

function toInputItems(input) {
  if (typeof input === 'string') return [{ role: 'user', content: input }];
  return Array.isArray(input) ? input.slice() : [];
}

function serializeToolOutput(value) {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value === undefined ? null : value); } catch { return String(value); }
}

/**
 * Agentic tool loop. Calls the model, executes every `function_call` item through `handlers`
 * (map of tool name -> async (args, ctx) => result), feeds `function_call_output` back and repeats
 * until the model returns no more function calls or `maxTurns` is reached.
 *
 * opts: createResponse options (tier/task/model/effort/instructions/input/tools/jsonSchema/
 *       maxOutputTokens/toolChoice) plus:
 *   handlers: { [toolName]: (args, { callId, turn }) => any | Promise<any> }
 *   maxTurns: model calls allowed (default 6). The last turn is sent with tool_choice 'none'
 *             so the model must answer; if it still asks for tools the loop throws (502).
 *   usePreviousResponseId: chain with previous_response_id (store:true) instead of replaying the
 *             full input each turn (default false: full replay, works with store:false / ZDR).
 *   onToolCall: optional ({name, arguments, output, error, turn}) => void
 *
 * Handler errors never abort the loop: they are returned to the model as {"error": "..."}.
 * Returns { text, json?, citations, toolCalls, responseId, model, usage, turns, status }.
 */
async function runToolLoop(opts) {
  const { handlers = {}, maxTurns = 6, usePreviousResponseId = false, onToolCall, tools, jsonSchema, ...rest } = opts;
  const apiTools = (tools || []).map(toResponsesTool);
  let input = toInputItems(opts.input);
  let previousResponseId = opts.previousResponseId;
  const toolCalls = [];
  const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  const citations = [];

  for (let turn = 1; turn <= Math.max(1, maxTurns); turn++) {
    const lastTurn = turn === Math.max(1, maxTurns);
    const response = await createRawResponse({
      ...rest,
      input,
      tools: apiTools,
      jsonSchema,
      previousResponseId,
      store: usePreviousResponseId ? true : rest.store,
      toolChoice: lastTurn && apiTools.length ? 'none' : rest.toolChoice,
    });

    if (response.status === 'incomplete') {
      const reason = response.incomplete_details && response.incomplete_details.reason;
      const err = new Error(`Response incomplete${reason ? `: ${reason}` : ''}. Increase maxOutputTokens.`);
      err.statusCode = 502;
      throw err;
    }
    if (response.status === 'failed') {
      const err = new Error('AI provider response failed');
      err.detail = response.error && response.error.message;
      err.statusCode = 502;
      throw err;
    }
    if (response.usage) {
      usage.input_tokens += response.usage.input_tokens || 0;
      usage.output_tokens += response.usage.output_tokens || 0;
      usage.total_tokens += response.usage.total_tokens || 0;
    }
    citations.push(...extractCitations(response));

    const calls = extractFunctionCalls(response);
    if (!calls.length) {
      const text = extractText(response);
      const result = { text, citations, toolCalls, responseId: response.id, model: response.model, usage, turns: turn, status: response.status };
      if (jsonSchema) {
        try { result.json = JSON.parse(text); } catch {
          const err = new Error('Model did not return valid JSON for the requested schema');
          err.statusCode = 502;
          throw err;
        }
      }
      return result;
    }
    if (lastTurn) {
      const err = new Error(`Tool loop exceeded maxTurns (${maxTurns})`);
      err.statusCode = 502;
      throw err;
    }

    const outputs = [];
    for (const call of calls) {
      const handler = handlers[call.name];
      let output; let error;
      if (typeof handler !== 'function') {
        error = `Unknown tool: ${call.name}`;
        output = { error };
      } else {
        try { output = await handler(call.arguments, { callId: call.callId, turn }); } catch (e) {
          error = (e && e.message) || 'Tool failed';
          output = { error };
        }
      }
      toolCalls.push({ name: call.name, arguments: call.arguments, output, error, turn });
      if (typeof onToolCall === 'function') onToolCall({ name: call.name, arguments: call.arguments, output, error, turn });
      outputs.push({ type: 'function_call_output', call_id: call.callId, output: serializeToolOutput(output) });
    }

    if (usePreviousResponseId) {
      previousResponseId = response.id;
      input = outputs;
    } else {
      input = [...input, ...(response.output || []), ...outputs];
    }
  }
  /* istanbul ignore next */
  throw new Error('Tool loop ended unexpectedly');
}

module.exports = {
  RESPONSES_URL, TIERS, resolveTier, resolveOpenAIKey, providerHttpError,
  extractText, extractCitations, extractFunctionCalls, strictifySchema,
  createRawResponse, createResponse, createConversation, deleteConversation, runToolLoop, webSearchTool, toResponsesTool,
};
