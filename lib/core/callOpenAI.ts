import { responsesClient, ToolHandler, FunctionTool } from "./responsesClient";
import { openaiFunctionRouter, ToolContext } from "./openaiFunctionRouter";
import { withUntrustedNotice } from "./untrusted";
import { logger } from "./logger";
import type { ModelTier } from "./modelConfig";

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: any;
  };
}

interface CallOpenAIOptions {
  /** Legacy names (gpt-5.2, gpt-5.2-thinking, ...) map to tiers; other ids are used verbatim. */
  model?: string;
  tier?: ModelTier;
  /** Deprecated and ignored: reasoning models / the Responses API do not accept temperature. */
  temperature?: number;
  tools?: ToolDefinition[];
  systemPrompt?: string;
  /** Enable the built-in web_search tool for research prompts. */
  webSearch?: boolean;
  /** Structured output. When set the parsed JSON object is returned instead of a string. */
  jsonSchema?: { name?: string; schema: any; strict?: boolean };
  maxOutputTokens?: number;
  maxTurns?: number;
  /** Authenticated run context (user + contact). Required for any tool that acts on CRM data. */
  context?: ToolContext;
  /** BYOK: whose saved OpenAI key to use. Defaults to context.userId when a run context is given. */
  userId?: string | undefined;
  /** BYOK: explicit key (takes precedence over userId). */
  apiKey?: string | undefined;
}

/**
 * Generic helper for calling OpenAI (Responses API) with optional tools.
 * Function calls are executed through openaiFunctionRouter and fed back to the model until it
 * produces a final answer. Returns the final text (or parsed JSON when jsonSchema is set).
 * If the model only acted via tools and produced no text, the last tool result is returned.
 */
export async function callOpenAI(
  userPrompt: string,
  options: CallOpenAIOptions = {}
): Promise<string | any> {
  const { model, tier, tools = [], systemPrompt, webSearch, jsonSchema, maxOutputTokens, maxTurns, context, apiKey } = options || {};
  const userId: string | undefined = options?.userId ?? context?.userId;

  const apiTools: any[] = tools.map((t) => ({
    type: "function",
    name: t.function.name,
    description: t.function.description || "",
    parameters: t.function.parameters,
    strict: false
  } as FunctionTool));
  if (webSearch) apiTools.push({ type: "web_search" });

  const handlers: Record<string, ToolHandler> = {};
  for (const t of tools) {
    handlers[t.function.name] = (args) => openaiFunctionRouter(t.function.name, args, context);
  }

  logger.debug("Calling OpenAI Responses API", { model, tier, hasTools: apiTools.length > 0 });

  const result = await responsesClient.runToolLoop({
    model,
    tier,
    instructions: withUntrustedNotice(systemPrompt),
    input: userPrompt,
    tools: apiTools,
    handlers,
    jsonSchema,
    maxOutputTokens: maxOutputTokens || 8000,
    maxTurns: maxTurns || 4,
    userId,
    apiKey
  });

  if (jsonSchema) return result.json;
  if (result.text) return result.text;
  if (result.toolCalls.length) return result.toolCalls[result.toolCalls.length - 1].output;
  return "";
}
