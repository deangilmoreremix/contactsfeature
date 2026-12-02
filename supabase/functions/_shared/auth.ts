/**
 * Shared authentication, quota, input-limit and error helpers for Supabase Edge Functions.
 *
 * Why this exists: signup is open and the anon key is public, so a "valid JWT" is not a security
 * boundary. Every function that touches data or OpenAI must resolve the caller with
 * `auth.getUser()` (requireUser). AI calls use the CALLER's own OpenAI key (BYOK, see userKeys.ts);
 * an optional per-user daily quota (AI_QUOTA_ENABLED === 'true') can additionally be enforced.
 *
 * Errors: never return raw upstream (OpenAI / Postgres) error text. Use `jsonError` / `handleError`,
 * which log the detail server-side with a request id and return a generic message.
 */
import { createClient, type SupabaseClient, type User } from "https://esm.sh/@supabase/supabase-js@2";
import { bindRequestUser, isUserKeyError, runWithKeyContext } from "./userKeys.ts";

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

const ALLOW_HEADERS = "authorization, x-client-info, apikey, content-type";

/**
 * CORS headers honoring FUNCTION_ALLOW_ORIGINS (comma-separated). Unset => "*".
 * When set, the request Origin is echoed only if it is on the list.
 */
export function corsHeaders(req?: Request, methods = "POST, OPTIONS"): Record<string, string> {
  const raw = (Deno.env.get("FUNCTION_ALLOW_ORIGINS") ?? "").trim();
  const base: Record<string, string> = {
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": ALLOW_HEADERS,
  };
  if (!raw) return { ...base, "Access-Control-Allow-Origin": "*" };

  const allowed = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.includes("*")) return { ...base, "Access-Control-Allow-Origin": "*" };
  const origin = req?.headers.get("Origin") ?? "";
  const headers: Record<string, string> = { ...base, Vary: "Origin" };
  if (origin && allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  else if (!req) headers["Access-Control-Allow-Origin"] = allowed[0];
  return headers;
}

export function preflight(req: Request, methods?: string): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req, methods) });
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function newRequestId(): string {
  return crypto.randomUUID().slice(0, 8);
}

/** Generic JSON error response. `message` must be safe to show to the client. */
export function jsonError(status: number, message: string, requestId?: string, req?: Request): Response {
  return new Response(JSON.stringify({ error: message, ...(requestId ? { requestId } : {}) }), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

export function jsonOk(body: unknown, req?: Request, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

/**
 * Map any thrown value to a safe Response. HttpError messages are intentionally client-safe
 * (validation / auth / quota). Everything else is logged and replaced by a generic message.
 */
export function handleError(err: unknown, requestId: string, fn: string, req?: Request): Response {
  if (isUserKeyError(err)) {
    // BYOK: 402 {error, code, provider} for NO_API_KEY / INVALID_API_KEY / PROVIDER_QUOTA (500 if the key store is misconfigured).
    const body = err.toBody();
    if (err.status >= 500) console.error(`[${fn}] ${requestId} key service unavailable`);
    return new Response(JSON.stringify({ ...body, requestId }), {
      status: err.status,
      headers: { ...corsHeaders(req), "Content-Type": "application/json" },
    });
  }
  if (err instanceof HttpError) {
    if (err.status >= 500) console.error(`[${fn}] ${requestId}`, err);
    return jsonError(err.status, err.message, requestId, req);
  }
  console.error(`[${fn}] ${requestId} failed:`, err);
  const e = err as { name?: string; message?: string };
  if (e?.name === "AiServiceError") {
    return jsonError(502, "The AI service is temporarily unavailable. Please try again.", requestId, req);
  }
  if (typeof e?.message === "string" && e.message.includes("API key not configured")) {
    return jsonError(500, "The service is not configured.", requestId, req);
  }
  if (err instanceof SyntaxError) return jsonError(400, "Invalid request body", requestId, req);
  return jsonError(500, "Internal server error", requestId, req);
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface AuthContext {
  user: User;
  /** Client acting as the caller (RLS applies). */
  userClient: SupabaseClient;
  token: string;
  authHeader: string;
}

export function extractBearer(req: Request): string | null {
  const header = req.headers.get("Authorization") ?? "";
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Throws HttpError(401) unless the request carries a valid Supabase user JWT. */
export async function requireUser(req: Request): Promise<AuthContext> {
  const token = extractBearer(req);
  if (!token) throw new HttpError(401, "Authentication required");

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anon) {
    console.error("requireUser: SUPABASE_URL / SUPABASE_ANON_KEY not configured");
    throw new HttpError(500, "The service is not configured.");
  }

  const authHeader = `Bearer ${token}`;
  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await userClient.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "Authentication required");
  // BYOK: record the verified user for this request so shared AI helpers resolve THIS user's key.
  bindRequestUser(data.user.id);
  return { user: data.user, userClient, token, authHeader };
}

/** The per-user AI quota is optional (users spend their own credits): enforced only when AI_QUOTA_ENABLED === 'true'. */
export function isQuotaEnabled(): boolean {
  return Deno.env.get("AI_QUOTA_ENABLED") === "true";
}

/**
 * Optional per-user daily AI quota (AI_DAILY_QUOTA, default 500). A no-op, with no RPC, unless
 * AI_QUOTA_ENABLED === 'true'. When enabled it fails closed: 503 if the quota RPC is unavailable, 429 when exceeded.
 */
export async function consumeQuota(ctx: AuthContext): Promise<void> {
  if (!isQuotaEnabled()) return;
  const parsed = parseInt(Deno.env.get("AI_DAILY_QUOTA") ?? "", 10);
  const limit = Number.isFinite(parsed) && parsed > 0 ? parsed : 500;
  const { data, error } = await ctx.userClient.rpc("consume_ai_quota", { p_limit: limit });
  if (error) {
    // Fail closed: without the quota table we cannot bound spend.
    console.error("consume_ai_quota failed:", error.code, error.message);
    throw new HttpError(503, "Usage limits are temporarily unavailable. Please try again.");
  }
  if (data !== true) throw new HttpError(429, "Daily AI usage limit reached. Please try again tomorrow.");
}

/** requireUser + (optional) consumeQuota. Call FIRST in the handler, before reading the body or calling OpenAI. */
export async function requireUserWithQuota(req: Request): Promise<AuthContext> {
  const ctx = await requireUser(req);
  await consumeQuota(ctx);
  return ctx;
}

// ---------------------------------------------------------------------------
// Input limits
// ---------------------------------------------------------------------------

export function capArray<T>(arr: unknown, max: number): T[] {
  return Array.isArray(arr) ? (arr.slice(0, Math.max(0, max)) as T[]) : [];
}

export function capString(s: unknown, max: number): string {
  return typeof s === "string" ? s.slice(0, Math.max(0, max)) : "";
}

/** JSON.stringify then truncate; for embedding untrusted objects into prompts. */
export function capJson(value: unknown, max: number): string {
  let s = "";
  try {
    s = JSON.stringify(value ?? null) ?? "";
  } catch {
    s = "";
  }
  return s.slice(0, Math.max(0, max));
}

/**
 * Read a JSON body with a hard size cap, rejecting by Content-Length and by streamed size
 * before JSON.parse. Throws HttpError 413 (too large) or 400 (invalid JSON).
 */
export async function readJsonLimited<T = any>(req: Request, maxBytes = 1_000_000): Promise<T> {
  const declared = parseInt(req.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, "Request body too large");

  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "Request body required");

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch { /* ignore */ }
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(buf)) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

// ---------------------------------------------------------------------------
// Misc validation
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@<>()[\],;:"\\]+@[^\s@<>()[\],;:"\\]+\.[^\s@<>()[\],;:"\\]{2,}$/;

export function isValidEmail(v: unknown): v is string {
  return typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);
}

export function stripCrLf(s: string): string {
  return s.replace(/[\r\n\u2028\u2029]+/g, " ").trim();
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Handler wrappers
// ---------------------------------------------------------------------------

/** Quota (when enabled) is charged unless the caller explicitly sent `demo: true` (demo paths never reach OpenAI). */
export async function consumeQuotaUnlessDemo(ctx: AuthContext, body: unknown): Promise<void> {
  if (body && typeof body === "object" && (body as Record<string, unknown>)['demo'] === true) return;
  await consumeQuota(ctx);
}

/**
 * Wrap a handler so every response (including those built by local helpers) carries the CORS headers
 * from `corsHeaders(req)` (FUNCTION_ALLOW_ORIGINS) and OPTIONS preflights are answered uniformly.
 */
export function withCors(
  handler: (req: Request) => Promise<Response> | Response,
  methods = "POST, OPTIONS",
): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    if (req.method === "OPTIONS") return preflight(req, methods);
    // Per-request context so requireUser() can bind the verified user for BYOK key resolution.
    const res = await runWithKeyContext(() => handler(req));
    const headers = new Headers(res.headers);
    for (const key of [...headers.keys()]) {
      if (key.toLowerCase().startsWith("access-control-")) headers.delete(key);
    }
    for (const [k, v] of Object.entries(corsHeaders(req, methods))) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}
