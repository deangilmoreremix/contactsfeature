import { logger } from "../core/logger";
import { getEnv } from "../core/env";

/** OpenAI's speech endpoint rejects input longer than 4096 characters. */
export const MAX_TTS_CHARS = 4000;

export interface SynthesizedAudio {
  base64: string;
  mimeType: string;
}

/**
 * Text -> speech via the OpenAI audio endpoint (server-side only; the key never reaches the browser).
 * Throws with the provider's message on failure; never returns placeholder audio.
 */
export async function synthesizeSpeech(
  script: string,
  opts: { apiKey?: string; model?: string; voice?: string; fetchImpl?: typeof fetch } = {}
): Promise<SynthesizedAudio> {
  const text = (script || "").trim();
  if (!text) throw new Error("Cannot synthesize an empty script");
  if (text.length > MAX_TTS_CHARS) {
    throw new Error(`Script is too long for voice synthesis (${text.length} characters, max ${MAX_TTS_CHARS})`);
  }
  const apiKey = opts.apiKey || getEnv("OPENAI_API_KEY");
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured on the server");

  logger.info("Creating voice message from script");
  const doFetch = opts.fetchImpl || fetch;
  const res = await doFetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: opts.model || getEnv("SMARTCRM_TTS_MODEL") || "gpt-4o-mini-tts",
      voice: opts.voice || getEnv("SMARTCRM_TTS_VOICE") || "alloy",
      input: text,
      response_format: "mp3"
    })
  });

  if (!res.ok) {
    let detail = "";
    try {
      const j: any = await res.json();
      detail = j?.error?.message || "";
    } catch { /* non-JSON error body */ }
    const err: any = new Error(`Voice synthesis failed (${res.status})${detail ? `: ${detail}` : ""}`);
    err.statusCode = 502;
    throw err;
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Voice synthesis returned no audio");
  return { base64: buffer.toString("base64"), mimeType: "audio/mpeg" };
}

/** Converts a text script into base64-encoded mp3 audio. */
export async function createVoiceMessage(script: string): Promise<string> {
  return (await synthesizeSpeech(script)).base64;
}
