import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { VideoJobPayload } from "./types";
import type { DbClient } from "../memory/db";

/** Stores a video job. Callers acting for a user must have verified contact ownership first. */
export async function queueVideoJob(payload: VideoJobPayload, db: DbClient = supabase) {
  const { contact_id, template, script, props, mood, status, error: jobError } = payload;

  const { data, error } = await db
    .from("video_jobs")
    .insert({
      contact_id,
      template: template || "default",
      props: { ...(props || {}), script: (props && props.script) || script },
      status: status || "pending",
      ...(mood ? { mood } : {}),
      ...(jobError ? { error: jobError } : {})
    })
    .select("*")
    .maybeSingle();

  if (error || !data) {
    logger.error("Failed to queue video job", { contact_id, error });
    throw new Error(`Failed to save video job: ${error?.message || "no row returned"}`);
  }

  logger.info("Queued video job", { jobId: data.id });

  return data;
}
