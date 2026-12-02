/**
 * video-agent: builds a personalised video script + storyboard and queues a render job.
 *
 * POST { contactId: uuid, productUrl: http(s) URL, goal?: 'demo'|'followup'|'overview'|'onboarding',
 *        demo?: true }
 * 200  { contactId, jobId, script, storyboard: Scene[], videoUrl: null, status, message, mood,
 *        productUrl, demo? }
 *      status: 'queued'         a render provider is configured (VIDEO_RENDER_URL); job waits for a worker
 *              'needs_provider' no provider configured; plan saved, nothing rendered
 *              'demo'           demo output
 * videoUrl is always null here: rendering is asynchronous and never faked.
 * Tables: contacts (ownership, user_id), deals + agent_memory (read context; short-term memory upsert),
 *         video_jobs (insert).
 * AI: Responses API ("default" tier). The page is read by the model through the web_search tool,
 *     restricted to the page's host; this server never fetches the user-supplied URL (no SSRF).
 */
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { failure } = require('./_errors');
const { withAuthQuota } = require('./_quota');
const { supabase } = require('./_supabaseClient');
const { isDemoRequest } = require('./_demo');
const { createResponse, webSearchTool } = require('./_responses');
const { runVideoAgent } = require('../../lib/video/videoAgent');
const { loadOwnedContactAndDeal, isDemoRecord } = require('../../lib/memory/contactAccess');

const GOALS = ['demo', 'followup', 'overview', 'onboarding'];
const json = (statusCode, body) => ({ statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) });

function statusFor(e) {
  if (e && e.name === 'AccessError' && e.statusCode) return e.statusCode;
  if (e && e.statusCode === 429) return 429;
  if (e && e.statusCode >= 400) return 502;
  return 500;
}

function parseProductUrl(raw) {
  try {
    const u = new URL(raw);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || raw.length > 2000) return null;
    return u;
  } catch { return null; }
}

function demoResult(contactId, goal, productUrl) {
  return {
    contactId,
    jobId: null,
    script: `[Demo data] Hi there, I put together a quick ${goal} walkthrough. Here is what matters most for your team, and a simple next step.`,
    storyboard: [
      { scene: 1, durationSeconds: 8, visual: 'Demo data: title card', narration: 'Quick intro and why this matters.', onScreenText: 'Demo storyboard' },
      { scene: 2, durationSeconds: 20, visual: 'Demo data: product walkthrough', narration: 'Walk through the key value points.', onScreenText: 'Key value' },
      { scene: 3, durationSeconds: 10, visual: 'Demo data: call to action', narration: 'Suggest a short call.', onScreenText: 'Book a call' },
    ],
    videoUrl: null,
    status: 'demo',
    message: 'Demo mode: no AI call was made, nothing was saved and no video was rendered.',
    mood: 'friendly',
    productUrl: productUrl || null,
    demo: true,
  };
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return errorResponse(400, 'Invalid JSON body'); }
  if (!body || typeof body !== 'object') return errorResponse(400, 'Invalid JSON body');

  const contactId = typeof body.contactId === 'string' ? body.contactId.trim() : '';
  const rawUrl = typeof body.productUrl === 'string' ? body.productUrl.trim() : '';
  const goal = body.goal === undefined || body.goal === null || body.goal === '' ? 'demo' : body.goal;
  if (!contactId) return errorResponse(400, 'contactId is required');
  if (!rawUrl) return errorResponse(400, 'productUrl is required');
  if (!GOALS.includes(goal)) return errorResponse(400, `goal must be one of: ${GOALS.join(', ')}`);
  const url = parseProductUrl(rawUrl);
  if (!url) return errorResponse(400, 'productUrl must be a valid http(s) URL');

  if (isDemoRequest(body)) return json(200, demoResult(contactId, goal, rawUrl));

  try {
    const { contact } = await loadOwnedContactAndDeal(supabase, contactId, user.id);
    if (isDemoRecord(contact)) return json(200, demoResult(contactId, goal, rawUrl));

    const generate = async (prompt, schema, ctx) => {
      const res = await createResponse({
        userId: user.id,
        tier: 'default',
        input: prompt,
        tools: ctx.productUrl ? [webSearchTool({ allowedDomains: [url.hostname] })] : [],
        jsonSchema: schema,
        maxOutputTokens: 8000,
      });
      return res.json;
    };

    const result = await runVideoAgent(contactId, goal, { db: supabase, userId: user.id, productUrl: url.toString(), generate });
    const queued = result.status === 'pending';

    return json(200, {
      contactId,
      jobId: result.job_id,
      script: result.script,
      storyboard: result.storyboard,
      videoUrl: null,
      status: queued ? 'queued' : 'needs_provider',
      message: queued
        ? 'Script and storyboard saved and the render job is queued. The video is not ready yet.'
        : 'Script and storyboard saved. No video render provider is configured (set VIDEO_RENDER_URL), so nothing was rendered.',
      mood: result.mood,
      productUrl: url.toString(),
    });
  } catch (e) {
    const status = statusFor(e);
    return failure('video-agent', e, 'Failed to generate video plan', status);
  }
});
