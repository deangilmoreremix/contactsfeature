// Model selection for edge functions. GPT-5.2 only (see CLAUDE.md); override with SMARTCRM_MODEL.
//
// "gpt-5.2-thinking" and "gpt-5.2-instant" are SmartCRM task tiers, not OpenAI model ids (the API answers
// `model_not_found`). Mirror of netlify/functions/_modelMap.js: both resolve to `gpt-5.2`.
const TIERS: Record<string, string> = {
  "gpt-5.2-thinking": "gpt-5.2",
  "gpt-5.2-instant": "gpt-5.2",
  "gpt-5.1-thinking": "gpt-5.2",
  "gpt-5.1-instant": "gpt-5.2",
};
export const toApiModel = (name: string): string => TIERS[name] ?? name;

export const getModel = (): string => toApiModel(Deno.env.get("SMARTCRM_MODEL") ?? "gpt-5.2");
export const getFastModel = (): string => toApiModel(Deno.env.get("SMARTCRM_FAST_MODEL") ?? "gpt-5.2-instant");
