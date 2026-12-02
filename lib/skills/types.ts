export type SkillId =
  | "negotiation"
  | "budget_objection"
  | "competitor_intel"
  | "research"
  | "follow_up"
  | "risk_analysis";

export type SkillTier = "default" | "thinking" | "fast" | "pro";

/**
 * Minimal AI surface the skills need. Skills never import an AI client themselves: the caller
 * injects one (see ./ai.ts, which adapts the server-side OpenAI Responses helper).
 */
export interface SkillAI {
  text(
    prompt: string,
    opts?: { tier?: SkillTier; instructions?: string; webSearch?: boolean; maxOutputTokens?: number }
  ): Promise<string>;
  json<T = any>(
    prompt: string,
    opts: { name: string; schema: any; tier?: SkillTier; instructions?: string; maxOutputTokens?: number }
  ): Promise<T>;
}

export interface SkillContext {
  contact?: any;
  deal?: any;
  lastMessage?: string | null;
  extra?: any;
  ai: SkillAI;
}

export interface SkillResult {
  skillId: SkillId;
  output: string | any;
}

export interface Skill {
  id: SkillId;
  description: string;
  run: (ctx: SkillContext) => Promise<string | any>;
}
