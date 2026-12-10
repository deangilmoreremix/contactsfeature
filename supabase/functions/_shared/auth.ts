// Shared JWT check for edge functions that spend AI credits or read user data.
//
// The platform's verify_jwt only proves the token was signed by this project, and the public
// anon key is such a token. requireUser() confirms the caller is a signed-in user.
import { createClient, type SupabaseClient, type User } from "jsr:@supabase/supabase-js@2";

export type AuthedRequest = { user: User; supabase: SupabaseClient };

export async function requireUser(
  req: Request,
  corsHeaders: Record<string, string>,
): Promise<AuthedRequest | Response> {
  const authHeader = req.headers.get("Authorization") ?? "";
  const unauthorized = (message: string) =>
    new Response(JSON.stringify({ error: message }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  if (!authHeader.startsWith("Bearer ")) return unauthorized("Missing or invalid Authorization header");

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } },
  );

  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return unauthorized("Invalid or expired token");
  return { user: data.user, supabase };
}
