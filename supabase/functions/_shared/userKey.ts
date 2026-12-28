// BYOK key handling for edge functions. Mirrors netlify/functions/_userKey.js:
// AES-256-GCM, `v1.<iv>.<tag>.<ct>` (base64url parts), user id bound as AAD.
// Web Crypto appends the 16-byte tag to the ciphertext, so tag and ct are joined/split here.
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";

import { toApiModel } from "./model.ts";

export const ALLOWED_MODELS = ["gpt-5.2", "gpt-5.2-thinking", "gpt-5.2-instant", "gpt-5.2-pro"];

export class AiKeyRequiredError extends Error {
  status = 428;
  code = "ai_key_required";
  constructor(message = "Add your OpenAI API key in Settings to use AI features") {
    super(message);
  }
}

const fromB64u = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

async function importSecret(): Promise<CryptoKey> {
  const raw = Deno.env.get("KEY_ENCRYPTION_SECRET");
  if (!raw) throw new Error("KEY_ENCRYPTION_SECRET is not configured");
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  if (bytes.length !== 32) throw new Error("KEY_ENCRYPTION_SECRET must be 32 bytes (base64)");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["decrypt"]);
}

export async function decryptKey(ciphertext: string, userId: string): Promise<string> {
  const parts = String(ciphertext ?? "").split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Unsupported key format");
  const iv = fromB64u(parts[1]);
  const tag = fromB64u(parts[2]);
  const ct = fromB64u(parts[3]);
  const joined = new Uint8Array(ct.length + tag.length);
  joined.set(ct, 0);
  joined.set(tag, ct.length);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(userId) },
    await importSecret(),
    joined,
  );
  return new TextDecoder().decode(plain);
}

export function pickModel(preferred?: string | null): string {
  if (preferred && ALLOWED_MODELS.includes(preferred)) return preferred;
  return Deno.env.get("SMARTCRM_MODEL") ?? "gpt-5.2";
}

/** Load the caller's key with the service role (the table has no client policies). */
export async function getUserAi(
  userId: string,
  admin?: SupabaseClient,
): Promise<{ apiKey: string; model: string }> {
  const db = admin ??
    createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
      auth: { persistSession: false },
    });
  const { data: keyRow, error } = await db.from("user_ai_keys").select("ciphertext").eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Could not load AI settings");
  if (!keyRow?.ciphertext) throw new AiKeyRequiredError();

  let apiKey: string;
  try {
    apiKey = await decryptKey(keyRow.ciphertext, userId);
  } catch {
    throw new AiKeyRequiredError("Your saved OpenAI key could not be read. Please add it again in Settings.");
  }
  const { data: settings } = await db.from("user_ai_settings").select("preferred_model").eq("user_id", userId)
    .maybeSingle();
  return { apiKey, model: toApiModel(pickModel(settings?.preferred_model)) };
}

/** JSON Response for a missing key, for use in edge function catch blocks. */
export function aiKeyRequiredResponse(err: AiKeyRequiredError, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: err.message, code: err.code }), {
    status: 428,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** Resolve the caller's own key + model, or a ready-to-return 428 Response when they have none. */
export async function requireUserAi(
  userId: string,
  corsHeaders: Record<string, string>,
): Promise<{ apiKey: string; model: string } | Response> {
  try {
    return await getUserAi(userId);
  } catch (err) {
    if (err instanceof AiKeyRequiredError) return aiKeyRequiredResponse(err, corsHeaders);
    console.error("AI settings lookup failed");
    return new Response(JSON.stringify({ error: "Could not load AI settings" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

/** Response for when OpenAI rejects the user's key (HTTP 401 upstream). */
export function keyRejectedResponse(corsHeaders: Record<string, string>): Response {
  return aiKeyRequiredResponse(
    new AiKeyRequiredError("Your OpenAI API key was rejected. Check it in Settings."),
    corsHeaders,
  );
}
