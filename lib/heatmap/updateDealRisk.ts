import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { computeDealRisk } from "./computeDealRisk";
import type { RiskFactors } from "./types";
import type { HeatmapOptions } from "./types";

/**
 * Computes the risk and persists it on the deal. A persistence failure (for example the
 * 20260401000000_media_memory_heatmap migration has not been applied yet) does not discard the
 * computed result: it is returned with persisted=false and the database message.
 */
export async function updateDealRisk(dealId: string, opts: HeatmapOptions = {}) {
  const { risk_score, reason, next_action, factors } = await computeDealRisk(dealId, opts);
  return persistDealRisk(dealId, { risk_score, reason, next_action, factors }, opts);
}

/** Writes an already computed assessment to the deal (ownership must have been verified). */
export async function persistDealRisk(
  dealId: string,
  r: { risk_score: number; reason: string; next_action: string; factors: RiskFactors },
  opts: Pick<HeatmapOptions, "db"> = {}
) {
  const db = opts.db ?? supabase;
  const { risk_score, reason, next_action, factors } = r;

  const { error } = await db
    .from("deals")
    .update({
      risk_score,
      risk_reason: reason,
      next_action,
      risk_factors: factors,
      risk_updated_at: new Date().toISOString()
    })
    .eq("id", dealId);

  if (error) {
    logger.error("Heatmap: failed to update deal risk", { dealId, error });
  }

  return {
    deal_id: dealId,
    risk_score,
    reason,
    next_action,
    factors,
    persisted: !error,
    persist_error: error ? error.message || "database error" : null
  };
}
