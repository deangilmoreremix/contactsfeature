import { openai } from "./openaiClient";
import { logger } from "./logger";

interface CallModelOptions {
  model?: string;
  systemPrompt?: string;
}

/**
 * Plain-text model call for skills. Goes through the authenticated ai-proxy,
 * which runs it on the signed-in user's own OpenAI key (BYOK).
 */
export async function callModel(
  userPrompt: string,
  options: CallModelOptions = {}
): Promise<string> {
  const { model = "gpt-5.2", systemPrompt } = options;
  logger.debug("Calling model", { model });

  const res = await openai.responses.create({
    model,
    ...(systemPrompt ? { instructions: systemPrompt } : {}),
    input: userPrompt,
    max_output_tokens: 4000,
  });

  const text =
    (typeof res?.output_text === "string" && res.output_text) ||
    (res?.output ?? [])
      .flatMap((item: any) => item?.content ?? [])
      .map((c: any) => (c?.type === "output_text" ? c.text : ""))
      .join("");

  if (!text) throw new Error("The model returned no text");
  return text;
}
