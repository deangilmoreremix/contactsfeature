import { upsertMemory } from "./upsertMemory";
import type { DbClient } from "./db";

export async function updateShortTerm(
  contactId: string,
  payload: {
    last_message?: string;
    last_agent?: string;
    last_channel?: string;
    extra?: any;
  } | string,
  db?: DbClient
) {
  const data =
    typeof payload === "string"
      ? {
          last_message: payload,
          timestamp: new Date().toISOString()
        }
      : {
          ...payload,
          timestamp: new Date().toISOString()
        };

  return upsertMemory(contactId, "short", data, db);
}
