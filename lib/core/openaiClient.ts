/**
 * OpenAI access for shared library code that is bundled into the browser.
 *
 * The OpenAI key never reaches the browser (CLAUDE.md). This adapter exposes
 * the small slice of the SDK surface the library uses and sends every call
 * through the authenticated `ai-proxy` Netlify function, which holds the key,
 * forces GPT-5.2 models and caps output.
 */
import { aiProxyFetch } from "../../src/services/aiProxy";

type Payload = Record<string, any>;

async function callProxy(api: "responses" | "chat", payload: Payload): Promise<any> {
  const response = await aiProxyFetch(api, payload);
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`OpenAI request failed (${response.status}) ${detail.slice(0, 200)}`.trim());
  }
  return response.json();
}

const unsupported = (feature: string) => async (): Promise<never> => {
  throw new Error(`${feature} is not available through ai-proxy; it needs a dedicated server function`);
};

export const openai = {
  responses: {
    create: (payload: Payload): Promise<any> => {
      if (payload["stream"]) throw new Error("Streaming is not supported through ai-proxy");
      return callProxy("responses", payload);
    },
  },
  chat: {
    completions: {
      create: (payload: Payload): Promise<any> => {
        if (payload["stream"]) throw new Error("Streaming is not supported through ai-proxy");
        return callProxy("chat", payload);
      },
    },
  },
  audio: {
    speech: { create: unsupported("Text-to-speech") },
    transcriptions: { create: unsupported("Audio transcription") },
  },
};
