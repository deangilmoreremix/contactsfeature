/**
 * BYOK (bring-your-own-key) helpers for Supabase Edge Functions.
 *
 * Every AI call an edge function makes on a user's behalf must use THAT user's OpenAI key, stored in
 * public.user_api_keys (RLS on, no user policies: only the service role can read it). The caller is
 * authenticated first (auth.ts requireUser); the user id always comes from the verified JWT.
 *
 * Stored format (shared with netlify/functions/_userKeys.js):
 *   v1.<base64url(12-byte iv)>.<base64url(ciphertext || 16-byte GCM tag)>
 * AES-256-GCM, key = SHA-256(API_KEY_ENCRYPTION_SECRET). WebCrypto's AES-GCM output is already
 * ciphertext || tag, so decrypt() takes the whole second segment.
 *
 * Only Web-standard APIs (plus node:async_hooks, supported by the Supabase Edge runtime) are used so
 * the pure helpers can be unit tested under Node.
 *
 * Secrets: API_KEY_ENCRYPTION_SECRET (required, >= 16 chars), SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY. Optional dev escape hatch: ALLOW_PLATFORM_KEY === 'true' lets a platform
 * OPENAI_API_KEY be used when a user has no key of their own (default off).
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type KeyProvider = "openai" | "elevenlabs";

export type UserKeyErrorCode =
  | "NO_API_KEY"
  | "INVALID_API_KEY"
  | "PROVIDER_QUOTA"
  | "KEY_SERVICE_UNAVAILABLE";

const PUBLIC_MESSAGES: Record<UserKeyErrorCode, string> = {
  NO_API_KEY: "Add your OpenAI API key in Settings to use this feature.",
  INVALID_API_KEY: "Your OpenAI API key was rejected. Update it in Settings.",
  PROVIDER_QUOTA: "Your OpenAI account has no remaining quota.",
  KEY_SERVICE_UNAVAILABLE: "The service is not configured.",
};

/** Typed error mapped to a client response by handleError / userKeyErrorResponse. */
export class UserKeyError extends Error {
  code: UserKeyErrorCode;
  provider: KeyProvider;
  status: number;
  constructor(code: UserKeyErrorCode, provider: KeyProvider = "openai") {
    super(`User key error (${code})`);
    this.name = "UserKeyError";
    this.code = code;
    this.provider = provider;
    this.status = code === "KEY_SERVICE_UNAVAILABLE" ? 500 : 402;
  }
  /** Client-safe JSON body: {"error","code","provider"}. */
  toBody(): { error: string; code: UserKeyErrorCode; provider: KeyProvider } {
    return { error: PUBLIC_MESSAGES[this.code], code: this.code, provider: this.provider };
  }
}

export function isUserKeyError(err: unknown): err is UserKeyError {
  return err instanceof UserKeyError || (err as { name?: string } | null)?.name === "UserKeyError";
}

// ---------------------------------------------------------------------------
// Decryption (pure)
// ---------------------------------------------------------------------------

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decrypts a `v1.<iv>.<ciphertext||tag>` string. Throws on any malformed input or auth failure. */
export async function decryptKey(stored: string, secret: string): Promise<string> {
  if (typeof secret !== "string" || secret.length < 16) throw new Error("encryption secret missing or too short");
  if (typeof stored !== "string") throw new Error("invalid stored key");
  const parts = stored.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("unsupported stored key format");
  const iv = b64urlToBytes(parts[1]);
  const data = b64urlToBytes(parts[2]);
  if (iv.length !== 12 || data.length <= 16) throw new Error("malformed stored key");

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return new TextDecoder().decode(plain);
}

// ---------------------------------------------------------------------------
// Service-role read with a per-isolate cache
// ---------------------------------------------------------------------------

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { key: string; expires: number }>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Drop a cached key (call after the provider rejected it so an updated key is picked up). */
export function invalidateUserKey(userId: string, provider: KeyProvider = "openai"): void {
  cache.delete(`${userId}:${provider}`);
}

/** Test hook. */
export function clearUserKeyCache(): void {
  cache.clear();
}

/**
 * Returns the user's decrypted key for `provider`, or null if they have none. Reads user_api_keys with
 * the service role (RLS has no user policies). `userId` MUST come from a verified JWT.
 * Throws UserKeyError(KEY_SERVICE_UNAVAILABLE) if the server is misconfigured or the read/decrypt fails.
 */
export async function getUserKey(userId: string, provider: KeyProvider = "openai"): Promise<string | null> {
  if (!UUID.test(userId)) throw new UserKeyError("KEY_SERVICE_UNAVAILABLE", provider);
  const cacheKey = `${userId}:${provider}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.key;

  const secret = Deno.env.get("API_KEY_ENCRYPTION_SECRET");
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret || secret.length < 16 || !url || !serviceKey) {
    console.error("getUserKey: API_KEY_ENCRYPTION_SECRET / SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured");
    throw new UserKeyError("KEY_SERVICE_UNAVAILABLE", provider);
  }

  let encrypted: string | null = null;
  try {
    const endpoint = `${url.replace(/\/+$/, "")}/rest/v1/user_api_keys?select=encrypted_key` +
      `&user_id=eq.${encodeURIComponent(userId)}&provider=eq.${encodeURIComponent(provider)}&limit=1`;
    const res = await fetch(endpoint, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Accept: "application/json" },
    });
    if (!res.ok) {
      console.error("getUserKey: user_api_keys read failed with HTTP", res.status);
      throw new UserKeyError("KEY_SERVICE_UNAVAILABLE", provider);
    }
    const rows = await res.json();
    const first = Array.isArray(rows) ? rows[0] : null;
    encrypted = first && typeof first.encrypted_key === "string" ? first.encrypted_key : null;
  } catch (err) {
    if (isUserKeyError(err)) throw err;
    console.error("getUserKey: user_api_keys read failed:", (err as Error)?.name);
    throw new UserKeyError("KEY_SERVICE_UNAVAILABLE", provider);
  }
  if (!encrypted) return null;

  let key: string;
  try {
    key = await decryptKey(encrypted, secret);
  } catch (err) {
    // Wrong secret / corrupted row: never log key material.
    console.error("getUserKey: decrypt failed:", (err as Error)?.name);
    throw new UserKeyError("KEY_SERVICE_UNAVAILABLE", provider);
  }
  if (!key) return null;
  cache.set(cacheKey, { key, expires: Date.now() + CACHE_TTL_MS });
  return key;
}

/** Like getUserKey but throws UserKeyError('NO_API_KEY') (HTTP 402) when the user has no key. */
export async function requireUserKey(userId: string, provider: KeyProvider = "openai"): Promise<string> {
  const key = await getUserKey(userId, provider);
  if (!key) throw new UserKeyError("NO_API_KEY", provider);
  return key;
}

/**
 * The OpenAI key to use for a request made on behalf of `userId`: the user's own key, or, ONLY when the
 * Deno env ALLOW_PLATFORM_KEY === 'true' (dev escape hatch, default off), the platform OPENAI_API_KEY.
 */
export async function keyForRequest(userId: string | undefined | null): Promise<string> {
  if (userId) {
    const own = await getUserKey(userId, "openai");
    if (own) return own;
  }
  if (Deno.env.get("ALLOW_PLATFORM_KEY") === "true") {
    const platform = Deno.env.get("OPENAI_API_KEY");
    if (platform) return platform;
  }
  throw new UserKeyError("NO_API_KEY", "openai");
}

// ---------------------------------------------------------------------------
// Per-request context
// ---------------------------------------------------------------------------
// Helpers deep inside a function (e.g. createStructured) do not receive the auth context. withCors()
// (auth.ts) runs each request inside a context object and requireUser() records the verified user id in
// it, so the shared AI helpers can resolve THAT user's key without threading ids through every call.
// The context is per request (AsyncLocalStorage), never module-global, so concurrent requests in one
// isolate cannot see each other's user.

interface RequestKeyContext {
  userId?: string;
}

const als = new AsyncLocalStorage<RequestKeyContext>();

export function runWithKeyContext<T>(fn: () => T): T {
  return als.run({}, fn);
}

/** Called by requireUser with the verified user id. */
export function bindRequestUser(userId: string): void {
  const store = als.getStore();
  if (store) store.userId = userId;
}

export function currentRequestUserId(): string | undefined {
  return als.getStore()?.userId;
}

/** Maps an OpenAI HTTP failure to a UserKeyError (401 -> INVALID_API_KEY, quota -> PROVIDER_QUOTA) or null. */
export function userKeyErrorFromOpenAi(status: number, bodyText: string): UserKeyError | null {
  if (status === 401) return new UserKeyError("INVALID_API_KEY", "openai");
  if (status === 429 || status === 402 || status === 403) {
    if (/insufficient_quota|exceeded your current quota|billing_hard_limit|billing/i.test(bodyText)) {
      return new UserKeyError("PROVIDER_QUOTA", "openai");
    }
  }
  return null;
}
