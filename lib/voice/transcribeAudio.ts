import { logger } from "../core/logger";
import { getEnv } from "../core/env";

/**
 * Transcribes base64 audio with the OpenAI transcription endpoint (server-side).
 */
export async function transcribeAudio(
  base64: string,
  opts: { apiKey?: string; filename?: string; mimeType?: string; fetchImpl?: typeof fetch } = {}
): Promise<string> {
  const apiKey = opts.apiKey || getEnv("OPENAI_API_KEY");
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured on the server");
  logger.info("Transcribing audio");

  const buffer = Buffer.from(base64, "base64");
  const form = new FormData();
  form.append("model", getEnv("SMARTCRM_TRANSCRIBE_MODEL") || "gpt-4o-transcribe");
  form.append("file", new Blob([buffer], { type: opts.mimeType || "audio/webm" }), opts.filename || "audio.webm");

  const doFetch = opts.fetchImpl || fetch;
  const res = await doFetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form
  });
  if (!res.ok) {
    const j: any = await res.json().catch(() => null);
    throw new Error(`Transcription failed (${res.status})${j?.error?.message ? `: ${j.error.message}` : ""}`);
  }
  const json: any = await res.json();
  return String(json.text ?? "");
}
