import type { SkillAI } from "./types";

/** Shape of netlify/functions/_responses.js that we depend on. */
export interface ResponsesHelper {
  createResponse(opts: Record<string, any>): Promise<{ text: string; json?: any }>;
}

/**
 * Adapts the server-side OpenAI Responses helper (netlify/functions/_responses.js) to SkillAI.
 * No temperature / max_tokens are sent; structured output goes through text.format json_schema.
 * Failures are thrown, never replaced by canned output.
 */
export function createResponsesAI(responses: ResponsesHelper): SkillAI {
  return {
    async text(prompt, opts = {}) {
      const res = await responses.createResponse({
        tier: opts.tier || "default",
        instructions: opts.instructions,
        input: prompt,
        tools: opts.webSearch ? [{ type: "web_search" }] : undefined,
        maxOutputTokens: opts.maxOutputTokens || 6000,
      });
      const text = (res.text || "").trim();
      if (!text) throw new Error("The AI returned an empty response");
      return text;
    },
    async json(prompt, opts) {
      const res = await responses.createResponse({
        tier: opts.tier || "default",
        instructions: opts.instructions,
        input: prompt,
        jsonSchema: { name: opts.name, schema: opts.schema },
        maxOutputTokens: opts.maxOutputTokens || 6000,
      });
      if (res.json === undefined) throw new Error("The AI returned no structured output");
      return res.json;
    },
  };
}
