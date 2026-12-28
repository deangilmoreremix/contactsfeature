import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { requireUser } from "../_shared/auth.ts";
import { PublicError, safeError } from "../_shared/errors.ts";
import { getFastModel } from "../_shared/model.ts";
import { requireUserAi, keyRejectedResponse } from "../_shared/userKey.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const auth = await requireUser(req, corsHeaders);
  if (auth instanceof Response) return auth;

  try {
    const { task, dealId, options = {}, contact } = await req.json();
    const hasContact = contact !== null && typeof contact === "object";
    const hasDealId = typeof dealId === "string" && dealId.trim().length > 0;
    if (typeof task !== "string" || !task.trim() || (!hasDealId && !hasContact)) {
      throw new PublicError("task and a dealId or contact are required");
    }

    // Load the deal under the caller's RLS so one user cannot prompt about another user's deal.
    let deal: unknown = null;
    if (hasDealId) {
      const { data, error: dealError } = await auth.supabase
        .from("cf_deals")
        .select("*")
        .eq("id", dealId)
        .maybeSingle();
      if (dealError) throw dealError;
      deal = data;
    }
    if (!deal && !hasContact) return json(404, { error: "Deal not found" });

    const userAi = await requireUserAi(auth.user.id, corsHeaders);
    if (userAi instanceof Response) return userAi;
    const apiKey = userAi.apiKey;

    const prompt = `Perform this sales task for the deal below. Use only the data provided.\n` +
      `Task: ${task.slice(0, 500)}\nDeal: ${JSON.stringify(deal).slice(0, 4000)}\n` +
      `Contact: ${JSON.stringify(hasContact ? contact : null).slice(0, 4000)}\n` +
      `Options: ${JSON.stringify(options).slice(0, 1000)}`;

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: getFastModel(), reasoning: { effort: "none" }, input: prompt, max_output_tokens: 2000 }),
    });
    if (response.status === 401) return keyRejectedResponse(corsHeaders);
    if (!response.ok) {
      console.error("OpenAI error", response.status);
      return json(502, { error: "AI provider request failed" });
    }

    const data = await response.json();
    const result = (data.output ?? [])
      .filter((item: { type: string }) => item.type === "message")
      .flatMap((item: { content?: Array<{ type: string; text?: string }> }) => item.content ?? [])
      .filter((c: { type: string }) => c.type === "output_text")
      .map((c: { text?: string }) => c.text ?? "")
      .join("");
    if (!result) return json(502, { error: "AI returned an empty response" });

    return json(200, { result });
  } catch (error) {
    return json(error instanceof PublicError ? 400 : 500, { error: safeError(error) });
  }
});
