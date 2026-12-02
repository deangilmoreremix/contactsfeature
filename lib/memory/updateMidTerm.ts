import { upsertMemory } from "./upsertMemory";
import type { DbClient } from "./db";

export async function updateMidTerm(
  contactId: string,
  payload: {
    objection_patterns?: string[];
    engagement_patterns?: string[];
    tone_preferences?: string[];
    extra?: any;
  },
  db?: DbClient
) {
  const data = {
    ...payload,
    timestamp: new Date().toISOString()
  };

  return upsertMemory(contactId, "mid", data, db);
}
