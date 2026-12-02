import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { VoiceJobPayload } from "./types";
import type { DbClient } from "../memory/db";

/**
 * Stores a voice job. Callers acting for a user must have verified contact ownership first.
 * Without audio the job is 'pending' and processPendingVoiceJobs will synthesize it.
 */
export async function queueVoiceJob(payload: VoiceJobPayload, db: DbClient = supabase) {
  const { contact_id, script, audio_base64, audio_mime, mood, status, error: jobError } = payload;

  const { data, error } = await db
    .from("voice_jobs")
    .insert({
      contact_id,
      script,
      status: status || "pending",
      ...(audio_base64 ? { audio_base64, audio_mime: audio_mime || "audio/mpeg" } : {}),
      ...(mood ? { mood } : {}),
      ...(jobError ? { error: jobError } : {})
    })
    .select("*")
    .maybeSingle();

  if (error || !data) {
    logger.error("Failed to queue voice job", { contact_id, error });
    throw new Error(`Failed to save voice job: ${error?.message || "no row returned"}`);
  }

  logger.info("Queued voice job", { jobId: data.id });

  return data;
}
