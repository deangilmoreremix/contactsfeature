import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createStructured } from "../_shared/responses.ts";
import { generateImages } from "../_shared/images.ts";
import {
  HttpError,
  UUID_RE,
  capJson,
  capString,
  consumeQuota,
  handleError,
  jsonOk,
  newRequestId,
  preflight,
  withCors,
  readJsonLimited,
  requireUser,
} from "../_shared/auth.ts";

interface AIAERequest {
  deal_id?: string;
  contact_id?: string;
  action: string;
  generate_images?: boolean;
  custom_prompt?: string;
  /** When true, returns canned demo output without calling the API. */
  demo?: boolean;
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return preflight(req);
  const requestId = newRequestId();

  try {
    const auth = await requireUser(req);
    const {
      deal_id,
      contact_id,
      action,
      generate_images = false,
      custom_prompt,
      demo,
    }: AIAERequest = await readJsonLimited(req, 100_000);

    if (!action || typeof action !== "string") throw new HttpError(400, "Action is required");
    for (const id of [deal_id, contact_id]) {
      if (id !== undefined && id !== null && (typeof id !== "string" || !UUID_RE.test(id))) {
        throw new HttpError(400, "deal_id and contact_id must be valid UUIDs");
      }
    }
    const actionText = capString(action, 200);
    const customPrompt = capString(custom_prompt, 2000);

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
        recommendations: [`[demo] Review the open deal and confirm the buying committee for "${actionText}".`],
        next_steps: ["[demo] Schedule a follow-up call within 3 business days."],
        risks: ["[demo] No live data was analyzed."],
        confidence: "low",
        deal_health_score: null,
      };
    } else {
      await consumeQuota(auth);

      // Ground the analysis in real CRM rows (RLS applies via the caller's own client).
      let dealContext: unknown = null;
      let contactContext: unknown = null;
      const supabase = auth.userClient;
      if (deal_id) {
        const { data, error } = await supabase.from("deals").select("*").eq("id", deal_id).maybeSingle();
        if (error) throw error;
        if (data) { dealContext = data; contextUsed.push("deal"); }
      }
      if (contact_id) {
        const { data, error } = await supabase.from("contacts").select("*").eq("id", contact_id).maybeSingle();
        if (error) throw error;
        if (data) { contactContext = data; contextUsed.push("contact"); }
      }

      const instructions = `You are an expert AI Account Executive assistant. You help sales professionals manage deals, create compelling presentations, and close more business.

Capabilities: deal analysis and strategy, objection handling, presentation content, demo preparation, competitive intelligence, customer success planning.

Rules:
- Base every statement on the supplied CRM data and the request. If the data is thin or missing, say so in the risks and lower your confidence; never invent facts, figures, names, or quotes.
- Be specific and actionable, confident but realistic.
- confidence must be exactly one of "high", "medium", "low" and reflect how much real data you had.
- deal_health_score is an integer 1-100, or null when there is not enough deal data to judge.`;

      const input = `Action requested: ${actionText}

Deal record: ${dealContext ? capJson(dealContext, 12000) : (deal_id ? `id ${deal_id} (record not found)` : "none provided")}
Contact record: ${contactContext ? capJson(contactContext, 12000) : (contact_id ? `id ${contact_id} (record not found)` : "none provided")}
${customPrompt ? `Additional context: ${customPrompt}` : ""}

Provide recommendations covering immediate tactics, strategic positioning, risk mitigation, timeline and milestones, and success metrics.`;

      const { data, model } = await createStructured<typeof content>({
        userId: auth.user.id, // BYOK: the caller's own OpenAI key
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

    // Demo visuals via the Netlify image function (skipped for demo requests or when not configured).
    if (generate_images === true && demo !== true) {
      generatedImages = await generateImages(auth.authHeader, {
        prompt: customPrompt || `Create professional demo visuals for ${actionText}. Business presentation style, modern design, suitable for sales demos.`,
        variants: 3,
        aspect_ratio: "16:9",
        deal_id,
        contact_id,
      });
    }

    const result = {
      ...content,
      images: generatedImages,
      demo_visual_url: generatedImages.length > 0 ? generatedImages[0].url : null,
      action_performed: actionText,
      model: modelUsed,
      context_used: contextUsed,
      timestamp: new Date().toISOString(),
    };

    return jsonOk(result, req);
  } catch (error) {
    return handleError(error, requestId, "ai-ae", req);
  }
}));
