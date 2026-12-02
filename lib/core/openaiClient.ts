import OpenAI from "openai";
import { resolveOpenAIKey } from "./userKeys";

/**
 * Server-side OpenAI client, BYOK: the key is the calling user's own saved OpenAI key (`userId`), or an explicit
 * `apiKey`. There is no shared client and no process-wide key (concurrent requests belong to different users).
 * With neither, NoApiKeyError (HTTP 402, NO_API_KEY) is thrown; the platform OPENAI_API_KEY is used only when
 * ALLOW_PLATFORM_KEY === 'true'. The key is never read from a VITE_ variable and the client refuses to run in a browser.
 * Chat/response generation goes through ./responsesClient (Responses API); the SDK instance is also used for
 * endpoints the Responses API does not cover (audio transcription / speech).
 */
export async function getOpenAI(opts: { userId?: string | undefined; apiKey?: string | undefined } = {}): Promise<OpenAI> {
  const apiKey = await resolveOpenAIKey(opts);
  return new OpenAI({ apiKey });
}
