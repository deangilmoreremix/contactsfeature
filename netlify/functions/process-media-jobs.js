/**
 * Scheduled worker for queued voice and video jobs (runs every 10 minutes on production deploys).
 *
 * Opt-in by design, so nothing is sent or rendered unless you have configured it:
 *  - Video: runs only when VIDEO_RENDER_URL is set. It renders and stores a `video_url`; it does
 *    NOT email or send the video to anyone.
 *  - Voice: runs only when VOICE_AUTO_SEND === 'true' AND MCP_BASE_URL AND MCP_AUTH_TOKEN are set,
 *    because this step delivers audio to real contacts.
 * With none of those set the function is a no-op. Uses the service-role client, so it must never be
 * exposed over HTTP: Netlify only invokes scheduled functions itself.
 */
const { schedule } = require('@netlify/functions');
const { supabase } = require('./_supabaseClient');
const { createLogger } = require('./_logger');
const { processPendingVideoJobs } = require('../../lib/video/processVideoJobs');
const { processPendingVoiceJobs } = require('../../lib/voice/processVoiceJobs');

const log = createLogger('process-media-jobs');
const VIDEO_BATCH = 5;
const VOICE_BATCH = 10;

async function run() {
  const summary = { video: 'skipped (VIDEO_RENDER_URL not set)', voice: 'skipped (voice auto-send not enabled)' };

  if (process.env.VIDEO_RENDER_URL) {
    try {
      const jobs = await processPendingVideoJobs(VIDEO_BATCH, supabase);
      summary.video = `processed ${jobs.length}`;
    } catch (error) {
      log.error('Video job processing failed', { error: error.message });
      summary.video = 'failed';
    }
  }

  const voiceEnabled = process.env.VOICE_AUTO_SEND === 'true' && process.env.MCP_BASE_URL && process.env.MCP_AUTH_TOKEN;
  if (voiceEnabled) {
    try {
      const jobs = await processPendingVoiceJobs(VOICE_BATCH, supabase);
      summary.voice = `processed ${jobs.length}`;
    } catch (error) {
      log.error('Voice job processing failed', { error: error.message });
      summary.voice = 'failed';
    }
  }

  log.info('Media job run complete', summary);
  return summary;
}

exports.run = run;
exports.handler = schedule('*/10 * * * *', async () => {
  const summary = await run();
  return { statusCode: 200, body: JSON.stringify(summary) };
});
