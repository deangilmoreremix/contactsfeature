// Model selection for edge functions. GPT-5.2 only (see CLAUDE.md); override with SMARTCRM_MODEL.
export const getModel = (): string => Deno.env.get("SMARTCRM_MODEL") ?? "gpt-5.2";
export const getFastModel = (): string => Deno.env.get("SMARTCRM_FAST_MODEL") ?? "gpt-5.2-instant";
