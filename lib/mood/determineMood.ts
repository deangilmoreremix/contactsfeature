import { MoodId, MoodContextContact, MoodContextDeal } from "./types";

export interface MoodDecision {
  mood: MoodId;
  /** Human-readable explanation of the rule that fired (shown in the Mood panel). */
  reason: string;
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Very simple rule-based mood engine (no AI call, deterministic).
 * You can make this more advanced later (e.g. learned model, config-driven).
 */
export function decideMood(
  contact: MoodContextContact | null | undefined,
  deal: MoodContextDeal | null | undefined
): MoodDecision {
  const risk = num(deal?.risk_score);
  const stage = String(deal?.stage || "").toLowerCase();
  const status = String(contact?.status || "").toLowerCase();
  const objectionLevel = num(deal?.objection_level);

  // If the deal is risky or stalling -> urgent
  if (risk >= 70 || objectionLevel >= 7) {
    return {
      mood: "urgent",
      reason: risk >= 70
        ? `Deal risk score is ${risk} (70 or higher).`
        : `Objection level is ${objectionLevel} (7 or higher).`
    };
  }

  // If contact is unhappy / angry / churny -> calm
  if (["angry", "upset", "churn_risk", "churned"].includes(status)) {
    return { mood: "calm", reason: `Contact status is "${status}", so messaging should de-escalate.` };
  }

  // Proposal / negotiation stages -> precision
  if (stage === "proposal" || stage === "negotiation") {
    return { mood: "precision", reason: `Deal is in the ${stage} stage, which calls for specific, detailed messaging.` };
  }

  // Discovery / research / early stage -> insight
  if (stage === "discovery" || stage === "research") {
    return { mood: "insight", reason: `Deal is in the ${stage} stage, which calls for consultative messaging.` };
  }

  // Default mode
  return { mood: "friendly", reason: "No risk, status or stage rule matched, so the default friendly mood applies." };
}

export function determineMood(
  contact: MoodContextContact | null | undefined,
  deal: MoodContextDeal | null | undefined
): MoodId {
  return decideMood(contact, deal).mood;
}
