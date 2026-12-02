/**
 * Model tiers for the OpenAI Responses API (mirrors netlify/functions/_responses.js).
 * Override with SMARTCRM_MODEL / SMARTCRM_THINKING_MODEL / SMARTCRM_FAST_MODEL / SMARTCRM_PRO_MODEL.
 */
import { getEnv } from "./env";

export type ModelTier = "default" | "thinking" | "fast" | "pro";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

export interface TierConfig {
  model: string;
  effort: ReasoningEffort;
  mode?: "pro";
}

export function getTier(tier: ModelTier = "default"): TierConfig {
  const base = getEnv("SMARTCRM_MODEL") || "gpt-6.2-astra";
  switch (tier) {
    case "thinking":
      return { model: getEnv("SMARTCRM_THINKING_MODEL") || base, effort: (getEnv("SMARTCRM_THINKING_EFFORT") as ReasoningEffort) || "high" };
    case "fast":
      return { model: getEnv("SMARTCRM_FAST_MODEL") || "gpt-6-luna", effort: (getEnv("SMARTCRM_FAST_EFFORT") as ReasoningEffort) || "low" };
    case "pro":
      return { model: getEnv("SMARTCRM_PRO_MODEL") || base, effort: (getEnv("SMARTCRM_PRO_EFFORT") as ReasoningEffort) || "high", mode: "pro" };
    default:
      return { model: base, effort: (getEnv("SMARTCRM_EFFORT") as ReasoningEffort) || "medium" };
  }
}

/** Legacy model names used across the codebase -> tier. Unknown names are passed through as raw model ids. */
const LEGACY: Record<string, ModelTier> = {
  "gpt-5.2": "default",
  "gpt-5.1": "default",
  "gpt-5.2-thinking": "thinking",
  "gpt-5.1-thinking": "thinking",
  "gpt-5.2-instant": "fast",
  "gpt-5.1-instant": "fast",
  "gpt-5.2-pro": "pro",
};

export function resolveModelTier(model?: string, tier?: ModelTier): { tier?: ModelTier; model?: string } {
  if (tier) return { tier };
  if (model && LEGACY[model]) return { tier: LEGACY[model] };
  if (model) return { model };
  return { tier: "default" };
}
