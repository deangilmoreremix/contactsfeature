import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createStructured } from "../_shared/responses.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface AIAERequest {
  deal_id?: string;
  contact_id?: string;
  action: string;
  generate_images?: boolean;
  custom_prompt?: string;
  /** When true, returns canned demo output without calling the API. */
  demo?: boolean;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  try {
    const {
      deal_id,
      contact_id,
      action,
      generate_images = false,
      custom_prompt,
      demo,
    }: AIAERequest = await req.json();

    if (!action) {
      return new Response(
        JSON.stringify({ error: "Action is required" }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    let content: {
      recommendations: string[];
      next_steps: string[];
      risks: string[];
      confidence: string;
      deal_health_score: number | null;
    };
    let modelUsed = "demo";
    let contextUsed: string[] = [];

    if (demo === true) {
      // DEMO path: canned output, no API call.
      content = {
        recommendations: [`[demo] Review the open deal and confirm the buying committee for "${action}".`],
        next_steps: ["[demo] Schedule a follow-up call within 3 business days."],
        risks: ["[demo] No live data was analyzed."],
        confidence: "low",
        deal_health_score: null,
      };
    } else {
      // Ground the analysis in real CRM rows (RLS applies via the caller's token).
      let dealContext: unknown = null;
      let contactContext: unknown = null;
      const authHeader = req.headers.get("Authorization");
      if ((deal_id || contact_id) && authHeader) {
        const supabase = createClient(
          Deno.env.get("SUPABASE_URL") ?? "",
          Deno.env.get("SUPABASE_ANON_KEY") ?? "",
          { global: { headers: { Authorization: authHeader } } }
        );
        if (deal_id) {
          const { data } = await supabase.from("deals").select("*").eq("id", deal_id).maybeSingle();
          if (data) { dealContext = data; contextUsed.push("deal"); }
        }
        if (contact_id) {
          const { data } = await supabase.from("contacts").select("*").eq("id", contact_id).maybeSingle();
          if (data) { contactContext = data; contextUsed.push("contact"); }
        }
      }

      const instructions = `You are an expert AI Account Executive assistant. You help sales professionals manage deals, create compelling presentations, and close more business.

Capabilities: deal analysis and strategy, objection handling, presentation content, demo preparation, competitive intelligence, customer success planning.

Rules:
- Base every statement on the supplied CRM data and the request. If the data is thin or missing, say so in the risks and lower your confidence; never invent facts, figures, names, or quotes.
- Be specific and actionable, confident but realistic.
- confidence must be exactly one of "high", "medium", "low" and reflect how much real data you had.
- deal_health_score is an integer 1-100, or null when there is not enough deal data to judge.`;

      const input = `Action requested: ${action}

Deal record: ${dealContext ? JSON.stringify(dealContext) : (deal_id ? `id ${deal_id} (record not found)` : "none provided")}
Contact record: ${contactContext ? JSON.stringify(contactContext) : (contact_id ? `id ${contact_id} (record not found)` : "none provided")}
${custom_prompt ? `Additional context: ${custom_prompt}` : ""}

Provide recommendations covering immediate tactics, strategic positioning, risk mitigation, timeline and milestones, and success metrics.`;

      const { data, model } = await createStructured<typeof content>({
        tier: "thinking",
        instructions,
        input,
        schemaName: "ai_ae_recommendations",
        maxOutputTokens: 1500,
        schema: {
          type: "object",
          properties: {
            recommendations: { type: "array", items: { type: "string" } },
            next_steps: { type: "array", items: { type: "string" } },
            risks: { type: "array", items: { type: "string" } },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            deal_health_score: { type: ["integer", "null"] },
          },
          required: ["recommendations", "next_steps", "risks", "confidence", "deal_health_score"],
        },
      });
      content = data;
      modelUsed = model;
    }

    let generatedImages: any[] = [];

    // Generate demo visuals if requested
    if (generate_images) {
      try {
        const imageResponse = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/gemini-image-generator`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': req.headers.get('Authorization') || '',
          },
          body: JSON.stringify({
            prompt: custom_prompt || `Create professional demo visuals for ${action}. Business presentation style, modern design, suitable for sales demos.`,
            variants: 3,
            aspect_ratio: '16:9',
            deal_id,
            contact_id,
            agent_id: 'ai-ae-agent',
            feature: 'demo-visuals',
            format: 'presentation'
          })
        });

        if (imageResponse.ok) {
          const imageResult = await imageResponse.json();
          if (imageResult.success) {
            generatedImages = imageResult.images;
          }
        }
      } catch (imageError) {
        console.warn('Demo visual generation failed:', imageError);
        // Continue without images - don't fail the whole request
      }
    }

    const result = {
      ...content,
      images: generatedImages,
      demo_visual_url: generatedImages.length > 0 ? generatedImages[0].url : null,
      action_performed: action,
      model: modelUsed,
      context_used: contextUsed,
      timestamp: new Date().toISOString(),
    };

    return new Response(JSON.stringify(result), {
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    console.error("AI AE Agent failed:", error);
    return new Response(
      JSON.stringify({
        error: "AI AE Agent request failed",
        details: error instanceof Error ? error.message : "Unknown error",
      }),
      {
        status: errorStatus(error),
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});

/** 502 for upstream (OpenAI) failures, 500 otherwise. */
function errorStatus(error: unknown): number {
  const msg = error instanceof Error ? error.message : "";
  if (msg.includes("API key not configured")) return 500;
  if (msg.includes("OpenAI") || error instanceof SyntaxError) return 502;
  return 500;
}
