import { Skill } from "./types";

const RISK_SCHEMA = {
  type: "object",
  properties: {
    risk_score: { type: "number", description: "0 (no risk) to 100 (very high risk)" },
    reason: { type: "string" },
    next_move: { type: "string" },
  },
  required: ["risk_score", "reason", "next_move"],
};

export const riskAnalysisSkill: Skill = {
  id: "risk_analysis",
  description: "Analyzes risk of a deal based on context.",
  run: async ({ contact, deal, lastMessage, extra, ai }) => {
    const prompt = `
You are a deal risk analyst for an AI-powered CRM.

Contact:
${JSON.stringify(contact, null, 2)}

Deal:
${JSON.stringify(deal, null, 2)}

Last message (if any):
${lastMessage || "(none provided)"}

Extra signals:
${JSON.stringify(extra ?? {}, null, 2)}

Task:
1) Assign a risk_score from 0-100 (0 = no risk, 100 = very high risk).
2) Provide a 2-3 sentence explanation grounded only in the data above.
3) Suggest 1 best next move.
    `;

    const out = await ai.json<{ risk_score: number; reason: string; next_move: string }>(prompt, {
      name: "risk_analysis",
      schema: RISK_SCHEMA,
      tier: "thinking",
    });
    return { ...out, risk_score: Math.max(0, Math.min(100, Number(out.risk_score))) };
  },
};
