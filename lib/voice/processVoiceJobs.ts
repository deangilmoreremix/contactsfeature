import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { getEnv } from "../core/env";
import { synthesizeSpeech } from "./createVoiceMessage";
import { sendVoiceMessage } from "./sendVoiceMessage";
import { VoiceJobRecord } from "./types";
import type { DbClient } from "../memory/db";

/**
 * Fetches N pending jobs, synthesizes audio and (when a delivery provider is configured) sends it.
 * Needs a service-role client to see every user's jobs; run it from a trusted scheduler only.
 * Without MCP_BASE_URL no message is sent: the job ends as 'needs_provider' with the audio stored.
 */
export async function processPendingVoiceJobs(limit = 10, db: DbClient = supabase) {
  const { data: jobs, error } = await db
    .from("voice_jobs")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) {
    logger.error("Failed to fetch pending voice jobs", { error });
    throw error;
  }

  if (!jobs || jobs.length === 0) {
    logger.info("No pending voice jobs to process");
    return [];
  }

  const processed: VoiceJobRecord[] = [];
  const fail = (id: string, message: string) =>
    db.from("voice_jobs").update({ status: "failed", error: message }).eq("id", id);

  for (const job of jobs as VoiceJobRecord[]) {
    try {
      logger.info("Processing voice job", { jobId: job.id });

      // Claim the job so concurrent workers do not both process it.
      const { data: claimed } = await db
        .from("voice_jobs")
        .update({ status: "processing" })
        .eq("id", job.id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();
      if (!claimed) continue;

      const { data: contact, error: cErr } = await db
        .from("contacts")
        .select("id, email, user_id")
        .eq("id", job.contact_id)
        .maybeSingle();

      if (cErr || !contact?.email) {
        logger.error("Voice job contact not found or missing email", { jobId: job.id, cErr });
        await fail(job.id, "Contact not found or has no email address");
        continue;
      }

      // BYOK: background worker, so the voice is synthesized with the keys of the user who owns the contact.
      const audio = await synthesizeSpeech(job.script || "", { userId: (contact as any).user_id });

      if (!getEnv("MCP_BASE_URL")) {
        await db
          .from("voice_jobs")
          .update({ status: "needs_provider", audio_base64: audio.base64, audio_mime: audio.mimeType,
            error: "No voice delivery provider configured (MCP_BASE_URL). Audio was generated but not sent." })
          .eq("id", job.id);
        processed.push({ ...job, status: "needs_provider", audio_base64: audio.base64 });
        continue;
      }

      await sendVoiceMessage(contact.email, audio.base64);

      await db
        .from("voice_jobs")
        .update({ status: "sent", audio_base64: audio.base64, audio_mime: audio.mimeType, error: null })
        .eq("id", job.id);

      processed.push({ ...job, status: "sent", audio_base64: audio.base64 });
    } catch (e: any) {
      logger.error("Error processing voice job", { jobId: job.id, e });
      await fail(job.id, e?.message || "Voice job failed");
    }
  }

  return processed;
}
