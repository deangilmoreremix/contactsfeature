import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import type { HeatmapOptions, JsonGenerator, RiskFactors } from "./types";

interface DealRecord {
  id: string;
  contact_id: string | null;
  stage: string | null;
  value: number | null;
  risk_score: number | null;
  objection_level: number | null;
  stage_stagnation: number | null;
  days_since_reply: number | null;
  updated_at: string;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export class HeatmapError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
    this.name = "HeatmapError";
  }
}

/** Deterministic, explainable risk factors from the deal's own tracked fields. */
export function computeRiskFactors(deal: Partial<DealRecord>): RiskFactors {
  const replyFrequency = round2(clamp01(num(deal.days_since_reply) / 30));
  const stageDuration = round2(clamp01(num(deal.stage_stagnation) / 30));
  const objections = round2(clamp01(num(deal.objection_level) / 10));
  const baselineScore = Math.round(100 * (0.4 * replyFrequency + 0.3 * stageDuration + 0.3 * objections));
  return { replyFrequency, stageDuration, objections, baselineScore, stage: String(deal.stage || "unknown") };
}

const RISK_SCHEMA = {
  name: "deal_risk",
  schema: {
    type: "object",
    properties: {
      risk_score: { type: "number", description: "0 (no risk) to 100 (very high risk)" },
      reason: { type: "string" },
      next_action: { type: "string" }
    },
    required: ["risk_score", "reason", "next_action"]
  }
};

async function defaultGenerate(prompt: string, schema: { name: string; schema: any }, userId?: string) {
  // Lazy import so server handlers that inject `generate` never load the OpenAI SDK.
  const { callOpenAI } = await import("../core/callOpenAI");
  return callOpenAI(prompt, { tier: "thinking", jsonSchema: schema, userId });
}

/**
 * Loads a deal (+ its contact) and verifies ownership (`userId` is required).
 * Throws HeatmapError(404) for a missing deal or a deal owned by someone else (same message, so
 * ids cannot be probed).
 */
export async function loadDealContext(dealId: string, opts: Pick<HeatmapOptions, "db" | "userId"> = {}) {
  // Ownership is mandatory: a missing userId would let a caller read any tenant's deal.
  if (!opts.userId) throw new Error("loadDealContext requires a userId");
  const db = opts.db ?? supabase;

  const { data: deal, error: dErr } = await db
    .from("deals")
    .select("*")
    .eq("id", dealId)
    .maybeSingle();

  if (dErr) {
    logger.error("Heatmap: failed to load deal", { dealId, message: dErr.message });
    throw new HeatmapError("Failed to load deal", 500);
  }
  if (!deal || !deal.contact_id) throw new HeatmapError("Deal not found", 404);

  const typedDeal = deal as DealRecord;

  const { data: contact, error: cErr } = await db
    .from("contacts")
    .select("*")
    .eq("id", typedDeal.contact_id)
    .maybeSingle();

  if (cErr) {
    logger.error("Heatmap: failed to load contact", { dealId, message: cErr.message });
    throw new HeatmapError("Failed to load contact", 500);
  }
  if (!contact || contact.user_id !== opts.userId) {
    throw new HeatmapError("Deal not found", 404);
  }

  return { deal: typedDeal, contact: contact as any };
}

/** Asks the model for a risk score anchored on the deterministic factors. Does not persist. */
export async function assessDealRisk(
  ctx: { deal: DealRecord; contact: any },
  opts: Pick<HeatmapOptions, "generate" | "userId"> = {}
) {
  const { deal: typedDeal, contact } = ctx;
  // BYOK: the default generator runs with the key of the user who owns the contact.
  const generate: JsonGenerator = opts.generate ?? ((p, s) => defaultGenerate(p, s, contact?.user_id ?? opts.userId));
  const factors = computeRiskFactors(typedDeal);

  const prompt = `
You are a deal risk analyst for an AI-powered CRM.

Contact:
${JSON.stringify({ name: contact.name, company: contact.company, status: contact.status, title: contact.title }, null, 2)}

Deal:
${JSON.stringify({
    stage: typedDeal.stage,
    value: typedDeal.value,
    days_since_reply: typedDeal.days_since_reply,
    stage_stagnation_days: typedDeal.stage_stagnation,
    objection_level_0_to_10: typedDeal.objection_level,
    updated_at: typedDeal.updated_at
  }, null, 2)}

Deterministic risk factors (0 = no risk, 1 = max risk) and baseline score:
${JSON.stringify(factors, null, 2)}

Task:
1) Assign a risk_score from 0-100 (0 = no risk, 100 = very high risk). Stay close to the baseline unless the stage or deal value justify a different score.
2) Give a 1-2 sentence reason that cites the factors.
3) Suggest ONE best next action.
  `;

  const parsed = await generate(prompt, RISK_SCHEMA);
  const score = Number(parsed?.risk_score);
  if (!parsed || !Number.isFinite(score)) {
    throw new HeatmapError("The model returned an invalid risk assessment", 502);
  }

  return {
    deal: typedDeal,
    contact,
    risk_score: Math.round(Math.min(100, Math.max(0, score))),
    reason: String(parsed.reason || ""),
    next_action: String(parsed.next_action || ""),
    factors
  };
}

/** Load (with ownership check) + assess. Does not persist; see updateDealRisk. */
export async function computeDealRisk(dealId: string, opts: HeatmapOptions = {}) {
  const ctx = await loadDealContext(dealId, opts);
  return assessDealRisk(ctx, opts);
}
