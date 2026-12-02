/**
 * Shared OpenAI Responses API helper (server-side only).
 *
 * - Uses fetch against POST /v1/responses (no SDK needed, works in Netlify functions).
 * - Model tiers = model id + reasoning effort. Override with SMARTCRM_* env vars.
 * - Never sends `temperature`/`max_tokens` (not valid for reasoning models / Responses API).
 * - Reads output by concatenating every `output_text` part, never `output[0]`.
 */

const RESPONSES_URL = 'https://api.openai.com/v1/responses';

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
 * opts: { tier|task, model, effort, instructions, input, tools, toolChoice, jsonSchema,
 *         maxOutputTokens, previousResponseId, store, metadata, signal }
 */
async function createRawResponse(opts) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    const err = new Error('OPENAI_API_KEY is not configured on the server');
    err.statusCode = 500;
    throw err;
  }

  const tier = resolveTier(opts.tier || opts.task || 'default');
  const body = {
    model: opts.model || tier.model,
    input: opts.input,
    reasoning: { effort: opts.effort || tier.effort },
    store: opts.store === true,
  };
  if (tier.mode && !opts.model) body.reasoning.mode = tier.mode;
  if (opts.instructions) body.instructions = opts.instructions;
  if (opts.tools && opts.tools.length) body.tools = opts.tools;
  if (opts.toolChoice) body.tool_choice = opts.toolChoice;
  if (opts.maxOutputTokens) body.max_output_tokens = opts.maxOutputTokens;
  if (opts.previousResponseId) body.previous_response_id = opts.previousResponseId;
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
  if (!res.ok) {
    const err = new Error((data.error && data.error.message) || `OpenAI error ${res.status}`);
    err.statusCode = res.status;
    err.openai = data.error;
    throw err;
  }
  return data;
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

module.exports = {
  RESPONSES_URL, TIERS, resolveTier,
  extractText, extractCitations, extractFunctionCalls, strictifySchema,
  createRawResponse, createResponse,
};
