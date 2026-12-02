import { supabase } from "../core/supabaseClient";
import { MemoryType } from "./types";
import { logger } from "../core/logger";
import type { DbClient } from "./db";

export async function saveMemory(
  contactId: string,
  type: MemoryType,
  data: any,
  db: DbClient = supabase
) {
  const { error } = await db.from("agent_memory").insert({
    contact_id: contactId,
    memory_type: type,
    data
  });

  if (error) {
    logger.error("Failed to save memory", { contactId, type, error });
  }

  return { error };
}
