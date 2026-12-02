import { upsertMemory } from "./upsertMemory";
import type { DbClient } from "./db";

export async function updateLongTerm(
  contactId: string,
  payload: {
    history_summary?: string;
    win_loss_patterns?: string;
    key_preferences?: string;
    extra?: any;
  },
  db?: DbClient
) {
  const data = {
    ...payload,
    timestamp: new Date().toISOString()
  };

  return upsertMemory(contactId, "long", data, db);
}
