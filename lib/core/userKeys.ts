/**
 * BYOK (bring-your-own-key) for server-side lib code. Mirrors netlify/functions/_userKeys.js (same storage format,
 * same rules): each call runs with the provider key of the user it is for, read from public.user_api_keys with the
 * service role. A missing key throws NoApiKeyError (HTTP 402, code NO_API_KEY). The platform OPENAI_API_KEY is only
 * used when env ALLOW_PLATFORM_KEY === 'true' (dev escape hatch, default off).
 *
 * Stored format: `v1.<base64url(iv)>.<base64url(ciphertext || 16-byte tag)>`, AES-256-GCM, key = SHA-256 of env
 * API_KEY_ENCRYPTION_SECRET (>= 16 chars). Keys are never logged.
 */
import { supabase } from "./supabaseClient";
import { getEnv } from "./env";

export type KeyProvider = "openai" | "elevenlabs";

const LABEL: Record<KeyProvider, string> = { openai: "OpenAI", elevenlabs: "ElevenLabs" };
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { key: string; expires: number }>();

export class NoApiKeyError extends Error {
  statusCode = 402;
  code = "NO_API_KEY";
  provider: KeyProvider;
  constructor(provider: KeyProvider = "openai") {
    super(`Add your ${LABEL[provider]} API key in Settings to use this feature.`);
    this.name = "NoApiKeyError";
    this.provider = provider;
  }
}

export async function decryptKey(stored: string): Promise<string> {
  // Loaded lazily so importing this module never pulls in node:crypto until a stored key is actually decrypted.
  const { createDecipheriv, createHash } = await import("crypto");
  const parts = typeof stored === "string" ? stored.split(".") : [];
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Unsupported key format");
  const secret = getEnv("API_KEY_ENCRYPTION_SECRET");
  if (!secret || secret.length < 16) {
    throw new Error("API_KEY_ENCRYPTION_SECRET is not configured on the server (minimum 16 characters)");
  }
  const key = createHash("sha256").update(secret, "utf8").digest();
  const iv = Buffer.from(parts[1] ?? "", "base64url");
  const body = Buffer.from(parts[2] ?? "", "base64url");
  if (iv.length !== 12 || body.length < 17) throw new Error("Malformed key");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
}

/** Plaintext key saved by the user, or null. Throws if the key store cannot be read. */
export async function getUserKey(userId: string, provider: KeyProvider): Promise<string | null> {
  if (!userId) return null;
  const id = `${userId}:${provider}`;
  const hit = cache.get(id);
  if (hit && hit.expires > Date.now()) return hit.key;
  cache.delete(id);
  const { data, error } = await supabase
    .from("user_api_keys")
    .select("encrypted_key")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();
  if (error) throw Object.assign(new Error("Could not read the API key store"), { statusCode: 503 });
  if (!data?.encrypted_key) return null;
  let plain: string;
  try {
    plain = await decryptKey(data.encrypted_key);
  } catch (e: any) {
    if (/ENCRYPTION_SECRET/.test(e?.message || "")) throw e;
    throw Object.assign(new Error("Saved API key could not be decrypted"), { statusCode: 500 });
  }
  cache.set(id, { key: plain, expires: Date.now() + CACHE_TTL_MS });
  return plain;
}

export function clearKeyCache() {
  cache.clear();
}

/**
 * The key a call must use: explicit `apiKey`, else the user's saved key, else (ALLOW_PLATFORM_KEY=true only) the
 * platform env key, else NoApiKeyError.
 */
export async function resolveKey(provider: KeyProvider, opts: { userId?: string | undefined; apiKey?: string | undefined } = {}): Promise<string> {
  if (opts.apiKey) return opts.apiKey;
  const platform = getEnv(provider === "openai" ? "OPENAI_API_KEY" : "ELEVENLABS_API_KEY");
  const allowPlatform = getEnv("ALLOW_PLATFORM_KEY") === "true" && !!platform;
  if (opts.userId) {
    let key: string | null = null;
    try {
      key = await getUserKey(opts.userId, provider);
    } catch (e) {
      if (!allowPlatform) throw e;
    }
    if (key) return key;
  }
  if (allowPlatform) return platform;
  throw new NoApiKeyError(provider);
}

export const resolveOpenAIKey = (opts: { userId?: string | undefined; apiKey?: string | undefined } = {}) => resolveKey("openai", opts);
