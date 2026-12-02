import { getOpenAI } from "./openaiClient";
import { getTier, resolveModelTier, ModelTier } from "./modelConfig";
import { logger } from "./logger";

/**
 * Streams a Responses API completion and returns the full text.
 * `messages` are chat-style ({role, content}); system messages become `instructions`.
 * `onToken` receives each text delta as it arrives.
 */
export async function streamOpenAIResponse(
  messages: Array<{ role: string; content: any }>,
  model?: string,
  options: { tier?: ModelTier; onToken?: (token: string) => void; maxOutputTokens?: number; userId?: string; apiKey?: string } = {}
): Promise<string> {
  const resolved = resolveModelTier(model, options.tier || (model ? undefined : "fast"));
  const cfg = getTier(resolved.tier || "default");
  logger.debug("Starting streaming OpenAI response", { model: resolved.model || cfg.model });

  const instructions = messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => m.content).join("\n\n");
  const input = messages.filter((m) => m.role !== "system" && m.role !== "developer").map((m) => ({ role: m.role, content: m.content }));

  const body: any = {
    model: resolved.model || cfg.model,
    input,
    reasoning: { effort: cfg.effort },
    store: false,
    stream: true
  };
  if (instructions) body.instructions = instructions;
  if (options.maxOutputTokens) body.max_output_tokens = options.maxOutputTokens;

  // BYOK: the stream runs with the calling user's own OpenAI key (options.userId / options.apiKey).
  const stream: any = await (await getOpenAI({ userId: options.userId, apiKey: options.apiKey })).responses.create(body);

  let full = "";
  for await (const event of stream) {
    if (event.type === "response.output_text.delta") {
      full += event.delta;
      options.onToken?.(event.delta);
    } else if (event.type === "response.incomplete") {
      throw new Error("Response incomplete (token limit). Increase maxOutputTokens.");
    } else if (event.type === "response.failed" || event.type === "error") {
      throw new Error(event.response?.error?.message || event.message || "OpenAI stream failed");
    }
  }
  return full;
}
