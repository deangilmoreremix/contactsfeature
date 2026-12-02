import { logger } from "../core/logger";
import { getEnv } from "../core/env";
import { getUserKey, resolveOpenAIKey } from "../core/userKeys";

/** OpenAI's speech endpoint rejects input longer than 4096 characters. */
export const MAX_TTS_CHARS = 4000;

export interface SynthesizedAudio {
  base64: string;
  mimeType: string;
  /** Which provider produced the audio. */
  provider?: "elevenlabs" | "openai";
}

export interface SynthesizeOptions {
  /** BYOK: whose saved keys to use (the authenticated user, or the contact owner for background jobs). */
  userId?: string | undefined;
  /** Explicit OpenAI key (takes precedence over userId). */
  apiKey?: string | undefined;
  /** Explicit ElevenLabs key (takes precedence over userId). */
  elevenLabsKey?: string | undefined;
  /** ElevenLabs voice id. Falls back to env ELEVENLABS_DEFAULT_VOICE_ID, then the first voice of the account. */
  voiceId?: string | undefined;
  model?: string | undefined;
  voice?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

const ELEVEN_BASE = "https://api.elevenlabs.io";

/** Provider failures that concern the user's own key carry `provider` + status so the API layer can answer 402. */
function providerFailure(provider: "elevenlabs" | "openai", status: number, body: any): Error {
  const detail = body?.error?.message || body?.detail?.message || (typeof body?.detail === "string" ? body.detail : "");
  const upstreamStatus = body?.detail?.status;
  const quota = upstreamStatus === "quota_exceeded" || body?.error?.code === "insufficient_quota";
  const err: any = new Error(`Voice synthesis failed (${status})${detail ? `: ${detail}` : ""}`);
  err.provider = provider;
  // 401 -> INVALID_API_KEY, quota -> PROVIDER_QUOTA (HTTP 402 via netlify/functions/_errors.js); anything else is a 502.
  if (quota) { err.statusCode = 429; err.upstreamCode = "quota_exceeded"; }
  else if (status === 401) err.statusCode = 401;
  else err.statusCode = 502;
  return err;
}

/** ElevenLabs key for this request: explicit, the user's saved key, or (ALLOW_PLATFORM_KEY=true) ELEVENLABS_API_KEY. */
async function elevenLabsKeyFor(opts: SynthesizeOptions): Promise<string | null> {
  if (opts.elevenLabsKey) return opts.elevenLabsKey;
  if (opts.userId) {
    const saved = await getUserKey(opts.userId, "elevenlabs");
    if (saved) return saved;
  }
  if (getEnv("ALLOW_PLATFORM_KEY") === "true" && getEnv("ELEVENLABS_API_KEY")) return getEnv("ELEVENLABS_API_KEY");
  return null;
}

async function synthesizeWithElevenLabs(text: string, key: string, opts: SynthesizeOptions): Promise<SynthesizedAudio> {
  const doFetch = opts.fetchImpl || fetch;
  let voiceId = opts.voiceId || getEnv("ELEVENLABS_DEFAULT_VOICE_ID");
  if (!voiceId) {
    const vr = await doFetch(`${ELEVEN_BASE}/v1/voices`, { headers: { "xi-api-key": key } });
    if (!vr.ok) throw providerFailure("elevenlabs", vr.status, await vr.json().catch(() => null));
    const list: any = await vr.json().catch(() => null);
    voiceId = list?.voices?.[0]?.voice_id;
    if (!voiceId) throw new Error("Your ElevenLabs account has no voices. Add a voice or set a default voice id.");
  }
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(voiceId)) throw Object.assign(new Error("Invalid ElevenLabs voice id"), { statusCode: 400 });

  const res = await doFetch(`${ELEVEN_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: opts.model || getEnv("ELEVENLABS_MODEL") || "eleven_multilingual_v2" })
  });
  if (!res.ok) throw providerFailure("elevenlabs", res.status, await res.json().catch(() => null));
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Voice synthesis returned no audio");
  return { base64: buffer.toString("base64"), mimeType: "audio/mpeg", provider: "elevenlabs" };
}

/**
 * Text -> speech (server-side only; keys never reach the browser). BYOK: when the user has an ElevenLabs key the
 * audio is synthesized with ElevenLabs, otherwise with OpenAI TTS using the user's OpenAI key. With neither key a
 * NoApiKeyError (HTTP 402) is thrown. Throws with the provider's message on failure; never returns placeholder audio.
 */
export async function synthesizeSpeech(script: string, opts: SynthesizeOptions = {}): Promise<SynthesizedAudio> {
  const text = (script || "").trim();
  if (!text) throw new Error("Cannot synthesize an empty script");
  if (text.length > MAX_TTS_CHARS) {
    throw new Error(`Script is too long for voice synthesis (${text.length} characters, max ${MAX_TTS_CHARS})`);
  }

  const elevenKey = await elevenLabsKeyFor(opts);
  if (elevenKey) {
    logger.info("Creating voice message from script", { provider: "elevenlabs" });
    return synthesizeWithElevenLabs(text, elevenKey, opts);
  }

  const apiKey = await resolveOpenAIKey({ userId: opts.userId, apiKey: opts.apiKey });

  logger.info("Creating voice message from script", { provider: "openai" });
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
    let body: any = null;
    try { body = await res.json(); } catch { /* non-JSON error body */ }
    throw providerFailure("openai", res.status, body);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Voice synthesis returned no audio");
  return { base64: buffer.toString("base64"), mimeType: "audio/mpeg", provider: "openai" };
}

/** Converts a text script into base64-encoded mp3 audio. */
export async function createVoiceMessage(script: string, opts: SynthesizeOptions = {}): Promise<string> {
  return (await synthesizeSpeech(script, opts)).base64;
}
