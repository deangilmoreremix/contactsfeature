import { getSkill } from "./registry";
import { SkillContext, SkillId, SkillResult } from "./types";

export async function runSkill(skillId: SkillId, ctx: SkillContext): Promise<SkillResult> {
  const skill = getSkill(skillId);
  if (!ctx?.ai) throw new Error("runSkill requires an AI client in the skill context");
  const output = await skill.run(ctx);

  return {
    skillId,
    output
  };
}
