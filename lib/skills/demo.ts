import type { SkillId } from "./types";

/**
 * Canned output for demo/sample contacts ONLY. Every value is clearly labelled demo data and is
 * returned without any AI call or database write.
 */
export function demoSkillOutput(skillId: SkillId, contact?: any): any {
  const name = contact?.name || contact?.firstName || "there";
  const company = contact?.company || "your company";
  switch (skillId) {
    case "negotiation":
      return `[Demo content] Hi ${name}, I understand price matters. Teams like ${company} typically recover the cost within one quarter through time saved on follow-ups. Would a phased rollout help?`;
    case "budget_objection":
      return `[Demo content] Totally fair, ${name}. Could we start with a small pilot for ${company} so you can see the return before committing a larger budget?`;
    case "competitor_intel":
      return `[Demo content]\n- Typical alternatives: standalone CRMs plus separate email tools\n- Positioning: one AI-assisted workspace, less tool sprawl for ${company}`;
    case "research":
      return `[Demo content]\n- ${company} appears to be growing\n- Pain point: manual follow-ups\n- Opportunity: automate outreach`;
    case "follow_up":
      return `[Demo content] Hi ${name}, just checking in. Is a quick call this week still of interest? A simple yes or no is fine.`;
    case "risk_analysis":
      return { risk_score: 35, reason: "[Demo content] Moderate engagement, no recent objections.", next_move: "Send a short value recap and propose a call." };
  }
}
