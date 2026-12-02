import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { renderVideo, isVideoProviderConfigured } from "./renderVideo";
import { VideoJobRecord } from "./types";
import type { DbClient } from "../memory/db";

/**
 * Renders pending video jobs through the configured provider. Needs a service-role client; run it
 * from a trusted scheduler. Without VIDEO_RENDER_URL nothing is rendered and jobs are marked
 * 'needs_provider'. Rendered jobs end as 'ready' with `video_url`; this does NOT email or send the
 * video to the contact (delivery needs its own approved step).
 */
export async function processPendingVideoJobs(limit = 5, db: DbClient = supabase) {
  const { data: jobs, error } = await db
    .from("video_jobs")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) {
    logger.error("Failed to fetch pending video jobs", { error });
    throw error;
  }

  if (!jobs || jobs.length === 0) {
    logger.info("No pending video jobs to process");
    return [];
  }

  const processed: VideoJobRecord[] = [];
  const setJob = (id: string, patch: Record<string, unknown>) => db.from("video_jobs").update(patch).eq("id", id);

  for (const job of jobs as VideoJobRecord[]) {
    try {
      logger.info("Processing video job", { jobId: job.id });

      if (!isVideoProviderConfigured()) {
        await setJob(job.id, { status: "needs_provider", error: "No video render provider configured (VIDEO_RENDER_URL)" });
        continue;
      }

      const { data: claimed } = await db
        .from("video_jobs")
        .update({ status: "processing" })
        .eq("id", job.id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();
      if (!claimed) continue;

      const template = job.template || "default";
      const props = job.props || {};
      const script = props.script;
      if (!script) {
        await setJob(job.id, { status: "failed", error: "Job has no script" });
        continue;
      }

      const { videoUrl } = await renderVideo(template, script, props);
      await setJob(job.id, { status: "ready", video_url: videoUrl, error: null });
      processed.push({ ...job, status: "ready", video_url: videoUrl });
    } catch (e: any) {
      logger.error("Error processing video job", { jobId: job.id, e });
      await setJob(job.id, { status: "failed", error: e?.message || "Video job failed" });
    }
  }

  return processed;
}
