import { supabase } from "../core/supabaseClient";
import { LoadedMemory, MemoryRecord } from "./types";
import { logger } from "../core/logger";
import type { DbClient } from "./db";

/**
 * Loads the three memory layers for a contact, newest first.
 * Callers that read on behalf of a user must verify contact ownership BEFORE calling this
 * (agent_memory has no user_id; it is owned through contacts.user_id).
 * By default errors are logged and empty layers returned (prompt-context use); pass
 * `throwOnError` when the result is shown to a user so failures are never hidden.
 */
export async function loadAgentMemory(
  contactId: string,
  db: DbClient = supabase,
  throwOnError = false
): Promise<LoadedMemory> {
  const { data, error } = await db
    .from("agent_memory")
    .select("*")
    .eq("contact_id", contactId)
    .order("updated_at", { ascending: false });

  if (error) {
    logger.error("Failed to load agent memory", { contactId, error });
    if (throwOnError) throw new Error(`Failed to load agent memory: ${error.message || "database error"}`);
    return { short: [], mid: [], long: [] };
  }

  const rows = (data || []) as MemoryRecord[];
  return {
    short: rows.filter((d) => d.memory_type === "short"),
    mid: rows.filter((d) => d.memory_type === "mid"),
    long: rows.filter((d) => d.memory_type === "long")
  };
}
