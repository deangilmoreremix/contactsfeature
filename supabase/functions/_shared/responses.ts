/**
 * OpenAI Responses API helper for Supabase Edge Functions (Deno).
 * Mirrors netlify/functions/_responses.js: model tiers = model id + reasoning effort,
 * no temperature/max_tokens, robust output parsing.
 */

type Tier = "default" | "thinking" | "fast" | "pro";

const TIERS: Record<Tier, { model: string; effort: string; mode?: string }> = {
  default: { model: Deno.env.get("SMARTCRM_MODEL") || "gpt-6.2-astra", effort: "medium" },
  thinking: {
    model: Deno.env.get("SMARTCRM_THINKING_MODEL") || Deno.env.get("SMARTCRM_MODEL") || "gpt-6.2-astra",
    effort: "high",
  },
  fast: { model: Deno.env.get("SMARTCRM_FAST_MODEL") || "gpt-6-luna", effort: "low" },
  pro: { model: Deno.env.get("SMARTCRM_MODEL") || "gpt-6.2-astra", effort: "high", mode: "pro" },
};

export function extractText(response: any): string {
  if (typeof response?.output_text === "string" && response.output_text) return response.output_text;
  const parts: string[] = [];
  for (const item of response?.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type === "output_text" && typeof c.text === "string") parts.push(c.text);
    }
  }
  return parts.join("");
}

export interface ResponsesOptions {
  tier?: Tier;
  instructions: string;
  input: string;
  /** Visible output budget; headroom for reasoning tokens is added automatically. */
  maxOutputTokens?: number;
  /** Ask for a JSON object (the prompt must mention JSON). */
  json?: boolean;
}

export async function createText(opts: ResponsesOptions): Promise<string> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) throw new Error("OpenAI API key not configured");

  const tier = TIERS[opts.tier ?? "default"];
  const body: Record<string, unknown> = {
    model: tier.model,
    instructions: opts.instructions,
    input: opts.input,
    reasoning: { effort: tier.effort, ...(tier.mode ? { mode: tier.mode } : {}) },
    max_output_tokens: (opts.maxOutputTokens ?? 1000) + 8000,
    store: false,
  };
  if (opts.json) body.text = { format: { type: "json_object" } };

  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`OpenAI API error: ${await res.text()}`);
  }
  const data = await res.json();
  if (data.status === "incomplete") {
    throw new Error("OpenAI response incomplete (token limit reached)");
  }
  const text = extractText(data);
  if (!text) throw new Error("OpenAI returned no text output");
  return text;
}

export async function createJson<T = any>(opts: Omit<ResponsesOptions, "json">): Promise<T> {
  const text = await createText({ ...opts, json: true });
  try {
    return JSON.parse(text) as T;
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("The model did not return valid JSON");
    return JSON.parse(match[0]) as T;
  }
}


/**
 * Make a JSON schema valid for OpenAI strict structured outputs (same rules as
 * netlify/functions/_responses.js): additionalProperties:false and every property required;
 * formerly-optional properties become nullable.
 */
export function strictifySchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(strictifySchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: any = { ...schema };
  if (out.items) out.items = strictifySchema(out.items);
  for (const key of ["anyOf", "oneOf", "allOf"]) if (out[key]) out[key] = out[key].map(strictifySchema);
  if (out.properties) {
    const required = new Set<string>(out.required ?? []);
    const props: Record<string, any> = {};
    for (const [name, value] of Object.entries(out.properties)) {
      let prop: any = strictifySchema(value);
      if (!required.has(name) && prop && typeof prop === "object" && prop.type) {
        const types = Array.isArray(prop.type) ? prop.type : [prop.type];
        if (!types.includes("null")) {
          prop = { ...prop, type: [...types, "null"], ...(prop.enum ? { enum: [...prop.enum, null] } : {}) };
        }
      }
      props[name] = prop;
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

export interface StructuredOptions {
  tier?: Tier;
  instructions: string;
  /** User input: a string or Responses API input items (messages, input_file, input_image...). */
  input: string | Array<Record<string, unknown>>;
  /** JSON schema for the result (strictified automatically). */
  schema: Record<string, unknown>;
  schemaName: string;
  maxOutputTokens?: number;
  /** Enable the built-in web_search tool. */
  webSearch?: boolean | { searchContextSize?: "low" | "medium" | "high"; allowedDomains?: string[] };
}

export interface StructuredResult<T> {
  data: T;
  citations: Array<{ url: string; title: string }>;
  model: string;
  responseId: string;
}

/** Structured-output call with optional web search. Throws on API errors, incomplete or refused output. */
export async function createStructured<T = any>(opts: StructuredOptions): Promise<StructuredResult<T>> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) throw new Error("OpenAI API key not configured");

  const tier = TIERS[opts.tier ?? "default"];
  const tools: any[] = [];
  if (opts.webSearch) {
    const ws: any = { type: "web_search" };
    if (typeof opts.webSearch === "object") {
      if (opts.webSearch.searchContextSize) ws.search_context_size = opts.webSearch.searchContextSize;
      if (opts.webSearch.allowedDomains?.length) ws.filters = { allowed_domains: opts.webSearch.allowedDomains };
    }
    tools.push(ws);
  }

  const body: Record<string, unknown> = {
    model: tier.model,
    instructions: opts.instructions,
    input: opts.input,
    reasoning: { effort: tier.effort, ...(tier.mode ? { mode: tier.mode } : {}) },
    max_output_tokens: (opts.maxOutputTokens ?? 2000) + 8000,
    store: false,
    text: { format: { type: "json_schema", name: opts.schemaName, schema: strictifySchema(opts.schema), strict: true } },
    ...(tools.length ? { tools } : {}),
  };

  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`OpenAI API error: ${await res.text()}`);

  const data = await res.json();
  if (data.status === "incomplete") throw new Error("OpenAI response incomplete (token limit reached)");
  const text = extractText(data);
  if (!text) throw new Error("OpenAI returned no text output");

  const citations: Array<{ url: string; title: string }> = [];
  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      for (const a of c.annotations ?? []) {
        if (a.type === "url_citation") citations.push({ url: a.url, title: a.title || a.url });
      }
    }
  }

  return { data: JSON.parse(text) as T, citations, model: data.model, responseId: data.id };
}
