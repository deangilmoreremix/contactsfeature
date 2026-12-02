import { supabase } from "../core/supabaseClient";
import { createVideoScript, CreateVideoScriptOptions } from "./createVideoScript";
import { queueVideoJob } from "./queueVideoJob";
import { isVideoProviderConfigured } from "./renderVideo";
import { updateShortTerm } from "../memory/updateShortTerm";
import { logger } from "../core/logger";

/**
 * Builds a personalised script + storyboard and saves a video job.
 * Status is 'pending' (queued for a render worker) when a render provider is configured and
 * 'needs_provider' otherwise; nothing is rendered or delivered here.
 */
export async function runVideoAgent(
  contactId: string,
  template: string = "explainer",
  opts: CreateVideoScriptOptions = {}
) {
  const db = opts.db ?? supabase;
  const { scriptText, storyboard, mood } = await createVideoScript(contactId, template, opts);

  const status = isVideoProviderConfigured() ? "pending" : "needs_provider";
  const job = await queueVideoJob(
    {
      contact_id: contactId,
      template,
      script: scriptText,
      mood,
      status,
      error: status === "needs_provider" ? "No video render provider configured (VIDEO_RENDER_URL)" : null,
      props: { script: scriptText, storyboard, template, productUrl: opts.productUrl ?? null }
    },
    db
  );

  await updateShortTerm(contactId, { last_message: scriptText, last_agent: "video_agent", last_channel: "video" }, db);

  logger.info("Video agent saved job", { contactId, jobId: job.id, status });

  return {
    job_id: job.id as string,
    script: scriptText,
    storyboard,
    mood,
    template,
    status: status as "pending" | "needs_provider"
  };
}
