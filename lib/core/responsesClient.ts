/**
 * OpenAI Responses API client (server-side).
 * - snake_case request body as the API expects; never sends temperature / max_tokens
 * - reads output by concatenating every output_text part (never output[0])
 * - runToolLoop executes function_call items and feeds back function_call_output
 */

import { getOpenAI } from "./openaiClient";
import { NoApiKeyError } from "./userKeys";
import { logger } from "./logger";
import { getTier, resolveModelTier, ModelTier, ReasoningEffort } from "./modelConfig";

export interface FunctionTool {
  type: "function";
  name: string;
  description?: string;
  parameters: any;
  strict?: boolean;
}

export type ResponsesTool = FunctionTool | { type: "web_search"; [k: string]: any } | { type: string; [k: string]: any };

export interface ResponsesAPIRequest {
  model?: string;
  tier?: ModelTier;
  effort?: ReasoningEffort;
  input: any[] | string;
  instructions?: string;
  tools?: ResponsesTool[];
  toolChoice?: "auto" | "required" | "none" | { type: string; name?: string };
  jsonSchema?: { name?: string; schema: any; strict?: boolean };
  verbosity?: "low" | "medium" | "high";
  previousResponseId?: string;
  conversationId?: string;
  store?: boolean;
  maxOutputTokens?: number;
  /** BYOK: whose saved OpenAI key to use (the authenticated user, or the data owner for background flows). */
  userId?: string | undefined;
  /** BYOK: explicit key (takes precedence over userId). */
  apiKey?: string | undefined;
}

export interface FunctionCall {
  callId: string;
  name: string;
  arguments: any;
}

export interface NormalizedResponse {
  id: string;
  model: string;
  status: string;
  output: any[];
  text: string;
  functionCalls: FunctionCall[];
  usage: any;
}

export type ToolHandler = (args: any, ctx: { callId: string; turn: number }) => Promise<any> | any;

/** Accept chat-style tool definitions ({type:'function', function:{...}}) and Responses-style ones. */
export function toResponsesTool(tool: any): ResponsesTool {
  if (tool?.type === "function" && tool.function) {
    const f = tool.function;
    return { type: "function", name: f.name, description: f.description || "", parameters: f.parameters || { type: "object", properties: {} }, strict: false };
  }
  return tool;
}

export function extractText(output: any[] = []): string {
  const parts: string[] = [];
  for (const item of output) {
    if (item?.type !== "message") continue;
    for (const c of item.content || []) {
      if (c.type === "output_text" && typeof c.text === "string") parts.push(c.text);
    }
  }
  return parts.join("");
}

export function extractFunctionCalls(output: any[] = []): FunctionCall[] {
  return output
    .filter((i) => i?.type === "function_call")
    .map((i) => {
      let args: any = {};
      try {
        args = JSON.parse(i.arguments || "{}");
      } catch {
        /* keep {} */
      }
      return { callId: i.call_id, name: i.name, arguments: args };
    });
}

function strictify(schema: any): any {
  if (Array.isArray(schema)) return schema.map(strictify);
  if (!schema || typeof schema !== "object") return schema;
  const out: any = { ...schema };
  if (out.items) out.items = strictify(out.items);
  for (const k of ["anyOf", "oneOf", "allOf"]) if (out[k]) out[k] = out[k].map(strictify);
  if (out.properties) {
    const required = new Set<string>(out.required || []);
    const props: any = {};
    for (const [name, value] of Object.entries(out.properties)) {
      let p: any = strictify(value);
      if (!required.has(name) && p?.type) {
        const types = Array.isArray(p.type) ? p.type : [p.type];
        if (!types.includes("null")) p = { ...p, type: [...types, "null"], ...(p.enum ? { enum: [...p.enum, null] } : {}) };
      }
      props[name] = p;
    }
    out.properties = props;
    out.required = Object.keys(props);
    out.additionalProperties = false;
  }
  return out;
}

function buildBody(request: ResponsesAPIRequest): any {
  // userId / apiKey are credentials selectors, never part of the request body.
  const { tier, model } = resolveModelTier(request.model, request.tier);
  const cfg = getTier(tier || "default");
  const body: any = {
    model: model || cfg.model,
    input: request.input,
    reasoning: { effort: request.effort || cfg.effort },
    store: request.store === true || !!request.previousResponseId || !!request.conversationId
  };
  if (cfg.mode && !model) body.reasoning.mode = cfg.mode;
  if (request.instructions) body.instructions = request.instructions;
  if (request.tools?.length) body.tools = request.tools.map(toResponsesTool);
  if (request.toolChoice) body.tool_choice = request.toolChoice;
  if (request.maxOutputTokens) body.max_output_tokens = request.maxOutputTokens;
  if (request.previousResponseId) body.previous_response_id = request.previousResponseId;
  if (request.conversationId) body.conversation = request.conversationId;
  const text: any = {};
  if (request.verbosity) text.verbosity = request.verbosity;
  if (request.jsonSchema) {
    const strict = request.jsonSchema.strict !== false;
    text.format = {
      type: "json_schema",
      name: request.jsonSchema.name || "result",
      schema: strict ? strictify(request.jsonSchema.schema) : request.jsonSchema.schema,
      strict
    };
  }
  if (Object.keys(text).length) body.text = text;
  return body;
}

export class ResponsesClient {
  async createResponse(request: ResponsesAPIRequest): Promise<NormalizedResponse> {
    const started = Date.now();
    const body = buildBody(request);
    try {
      const response: any = await (await getOpenAI({ userId: request.userId, apiKey: request.apiKey })).responses.create(body);

      if (response.status === "incomplete") {
        const reason = response.incomplete_details?.reason;
        throw new Error(`Response incomplete${reason ? `: ${reason}` : ""}. Increase maxOutputTokens.`);
      }
      if (response.status === "failed") {
        throw new Error(response.error?.message || "OpenAI response failed");
      }

      const result: NormalizedResponse = {
        id: response.id,
        model: response.model,
        status: response.status,
        output: response.output || [],
        text: extractText(response.output),
        functionCalls: extractFunctionCalls(response.output),
        usage: response.usage
      };
      logger.info("Responses API request completed", {
        responseId: result.id,
        model: result.model,
        inputTokens: result.usage?.input_tokens,
        outputTokens: result.usage?.output_tokens,
        reasoningTokens: result.usage?.output_tokens_details?.reasoning_tokens,
        processingTime: Date.now() - started
      });
      return result;
    } catch (error) {
      logger.error("Responses API request failed", { error: (error as Error).message, model: body.model, processingTime: Date.now() - started });
      if (error instanceof NoApiKeyError) throw error;
      const status = (error as any)?.status;
      if (status === 401 || (status === 429 && (error as any)?.code === "insufficient_quota")) {
        // Surface the user's own key problem with the same shape the Netlify layer maps to HTTP 402.
        throw Object.assign(new Error(`AI provider error (${status})`), { statusCode: status, provider: "openai", upstreamCode: (error as any)?.code });
      }
      throw error;
    }
  }

  /**
   * Runs the model until it stops requesting tools or maxTurns is reached.
   * Handler errors are returned to the model as {"error": "..."} instead of aborting the loop.
   * The final allowed turn forces tool_choice "none"; if the model still wants tools the loop throws.
   */
  async runToolLoop(
    request: ResponsesAPIRequest & { handlers: Record<string, ToolHandler>; maxTurns?: number }
  ): Promise<{ text: string; json?: any; toolCalls: Array<{ name: string; arguments: any; output: any; error?: string; turn: number }>; turns: number; responseId: string; usage: any }> {
    const { handlers, maxTurns = 6, ...base } = request;
    let input: any[] = typeof base.input === "string" ? [{ role: "user", content: base.input }] : [...base.input];
    const toolCalls: Array<{ name: string; arguments: any; output: any; error?: string; turn: number }> = [];
    const turns = Math.max(1, maxTurns);

    for (let turn = 1; turn <= turns; turn++) {
      const last = turn === turns;
      const response = await this.createResponse({
        ...base,
        input,
        toolChoice: last && base.tools?.length ? "none" : base.toolChoice
      });

      if (!response.functionCalls.length) {
        const result: any = { text: response.text, toolCalls, turns: turn, responseId: response.id, usage: response.usage };
        if (base.jsonSchema) {
          try {
            result.json = JSON.parse(response.text);
          } catch {
            throw new Error("Model did not return valid JSON for the requested schema");
          }
        }
        return result;
      }
      if (last) throw new Error(`Tool loop exceeded maxTurns (${maxTurns})`);

      const outputs: any[] = [];
      for (const call of response.functionCalls) {
        const handler = handlers[call.name];
        let output: any;
        let error: string | undefined;
        if (!handler) {
          error = `Unknown tool: ${call.name}`;
          output = { error };
        } else {
          try {
            output = await handler(call.arguments, { callId: call.callId, turn });
          } catch (e: any) {
            error = e?.message || "Tool failed";
            output = { error };
          }
        }
        toolCalls.push({ name: call.name, arguments: call.arguments, output, error, turn });
        outputs.push({ type: "function_call_output", call_id: call.callId, output: typeof output === "string" ? output : JSON.stringify(output ?? null) });
      }
      input = [...input, ...response.output, ...outputs];
    }
    throw new Error("Tool loop ended unexpectedly");
  }
}

export const responsesClient = new ResponsesClient();
