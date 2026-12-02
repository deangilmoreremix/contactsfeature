import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createText } from "../_shared/responses.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** 502 for upstream (OpenAI) failures, 500 otherwise. */
function errorStatus(error: unknown): number {
  const msg = error instanceof Error ? error.message : "";
  if (msg.includes("API key not configured")) return 500;
  return msg.includes("OpenAI") ? 502 : 500;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const { task, dealId, workspaceId, options = {}, contact, demo } = await req.json();

    if (!task || typeof task !== "string") {
      return json({ error: "task is required" }, 400);
    }

    // DEMO path: no API call.
    if (demo === true) {
      return json({
        result: `[demo] Task "${task}" for deal ${dealId ?? "n/a"}. No live analysis was performed.`,
        model: "demo",
      });
    }

    // Ground the task in the deal record when we can read it (RLS applies via caller token).
    let deal: unknown = null;
    const authHeader = req.headers.get("Authorization");
    if (dealId && authHeader) {
      const supabase = createClient(
        Deno.env.get("SUPABASE_URL") ?? "",
        Deno.env.get("SUPABASE_ANON_KEY") ?? "",
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data } = await supabase.from("deals").select("*").eq("id", dealId).maybeSingle();
      deal = data ?? null;
    }

    const instructions =
      `You are an expert AI sales assistant executing a named deal task for a CRM user. ` +
      `Complete the task using only the supplied deal, contact and option data. ` +
      `If key information is missing, state what is missing instead of inventing facts, figures, names or quotes. ` +
      `Return the finished deliverable as plain text, ready to use.`;

    const input = [
      `Task: ${task}`,
      `Deal ID: ${dealId ?? "none"}`,
      `Deal record: ${deal ? JSON.stringify(deal) : "not available"}`,
      contact ? `Contact: ${JSON.stringify(contact)}` : "",
      workspaceId ? `Workspace: ${workspaceId}` : "",
      `Options: ${JSON.stringify(options)}`,
    ].filter(Boolean).join("\n");

    const result = await createText({ tier: "fast", instructions, input, maxOutputTokens: 2000 });
    return json({ result });
  } catch (error) {
    console.error("execute-deal-ai failed:", error);
    return json({ error: error instanceof Error ? error.message : "Unknown error" }, errorStatus(error));
  }
});
