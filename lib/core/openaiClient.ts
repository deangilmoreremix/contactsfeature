import OpenAI from "openai";
import { getEnv } from "./env";

/**
 * Server-side OpenAI client. The key comes from OPENAI_API_KEY only; it is never read from a
 * VITE_ variable and the client refuses to run in a browser, so the key cannot ship to users.
 * Chat/response generation goes through ./responsesClient (Responses API); this SDK instance is
 * only used for endpoints the Responses API does not cover (audio transcription / speech).
 */
let client: OpenAI | null = null;

export function getOpenAI(): OpenAI {
  if (!client) {
    const apiKey = getEnv("OPENAI_API_KEY");
    if (!apiKey) throw new Error("OPENAI_API_KEY is not configured on the server");
    client = new OpenAI({ apiKey });
  }
  return client;
}

/** Lazy proxy so importing this module never throws when the key is absent. */
export const openai: OpenAI = new Proxy({} as OpenAI, {
  get(_target, prop) {
    return (getOpenAI() as any)[prop];
  }
});
