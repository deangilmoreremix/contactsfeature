import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { updateDealRisk } from "./updateDealRisk";
import type { HeatmapOptions } from "./types";

export async function recomputeAllDealRisks(limit = 50, opts: HeatmapOptions = {}) {
  if (!opts.userId) throw new Error("recomputeAllDealRisks requires a userId");
  const db = opts.db ?? supabase;
  let query = db
    .from("deals")
    .select("id, stage, contacts:contact_id!inner(user_id)")
    .neq("stage", "closed_won")
    .neq("stage", "closed_lost");
  if (opts.userId) query = query.eq("contacts.user_id", opts.userId);

  const { data, error } = await query.order("updated_at", { ascending: false }).limit(limit);

  if (error) {
    logger.error("Heatmap: failed to fetch deals for recompute", { error });
    throw error;
  }

  const ids = (data || []).map((d: any) => d.id as string);
  const results: any[] = [];

  for (const id of ids) {
    try {
      results.push(await updateDealRisk(id, opts));
    } catch (e) {
      logger.error("Heatmap: failed to recompute risk for deal", { id, e });
    }
  }

  return results;
}
