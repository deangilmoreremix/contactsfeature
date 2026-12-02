import { negotiationSkill } from "./negotiation";
import { budgetObjectionSkill } from "./budgetObjection";
import { competitorIntelSkill } from "./competitorIntel";
import { researchSkill } from "./research";
import { followUpSkill } from "./followUp";
import { riskAnalysisSkill } from "./riskAnalysis";
import { Skill, SkillId } from "./types";

export const skillRegistry: Record<SkillId, Skill> = {
  negotiation: negotiationSkill,
  budget_objection: budgetObjectionSkill,
  competitor_intel: competitorIntelSkill,
  research: researchSkill,
  follow_up: followUpSkill,
  risk_analysis: riskAnalysisSkill
};

export function isSkillId(skillId: unknown): skillId is SkillId {
  return typeof skillId === "string" && Object.prototype.hasOwnProperty.call(skillRegistry, skillId);
}

export function getSkill(skillId: SkillId): Skill {
  if (!isSkillId(skillId)) {
    throw new Error(`Unknown skill: ${skillId}`);
  }
  return skillRegistry[skillId];
}

export function listSkills(): Skill[] {
  return Object.values(skillRegistry);
}

/** Registry metadata safe to send to the browser (no functions). */
export function listSkillMeta(): Array<{ id: SkillId; description: string }> {
  return listSkills().map((s) => ({ id: s.id, description: s.description }));
}
