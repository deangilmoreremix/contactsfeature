/**
 * voice-agent: turns a rep's talking points into a personalised voicemail script and audio.
 *
 * POST { contactId: uuid, script: string (talking points, <= 3000 chars), mode?: 'sdr'|'ae',
 *        verbatim?: boolean (use script as-is instead of rewriting), demo?: true }
 * 200  { contactId, script, audioUrl: 'data:audio/mpeg;base64,...' | undefined, jobId,
 *        status: 'ready' | 'demo', delivered: false, mood, message, demo? }
 * Tables: contacts (ownership, user_id), deals + agent_memory (read context; short-term memory upsert),
 *         voice_jobs (insert: 'ready' with audio, or 'failed' with the error).
 * AI: Responses API ("fast" tier) for the script; OpenAI /v1/audio/speech for the audio.
 * Honest degradation: this endpoint NEVER sends the message. Delivery needs a provider (MCP_BASE_URL
 * VoiceAgent server) and is a separate step (lib/voice/processVoiceJobs.ts); `delivered` is always false.
 * Demo: body.demo === true or a demo contact record -> flagged output, no OpenAI call, no DB write.
 */
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { failure } = require('./_errors');
const { withAuthQuota } = require('./_quota');
const { supabase } = require('./_supabaseClient');
const { isDemoRequest } = require('./_demo');
const { createResponse } = require('./_responses');
const { runVoiceAgent, fillPlaceholders } = require('../../lib/voice/voiceAgent');
const { synthesizeSpeech } = require('../../lib/voice/createVoiceMessage');
const { loadOwnedContactAndDeal, isDemoRecord } = require('../../lib/memory/contactAccess');

const MAX_SCRIPT_CHARS = 3000;
const json = (statusCode, body) => ({ statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) });

function statusFor(e) {
  if (e && e.name === 'AccessError' && e.statusCode) return e.statusCode;
  if (e && e.statusCode === 429) return 429;
  if (e && e.statusCode >= 400) return 502; // upstream (OpenAI) failure, not the caller's auth
  return 500;
}

const generateTextFor = (userId) => async (prompt) => {
  const res = await createResponse({ userId, tier: 'fast', input: prompt, maxOutputTokens: 3000 });
  return res.text;
};

function demoResult(contactId, script, contact) {
  return {
    contactId,
    script: `[Demo data] ${fillPlaceholders(script, contact && typeof contact === 'object' ? contact : {})}`,
    jobId: null,
    status: 'demo',
    delivered: false,
    mood: 'friendly',
    message: 'Demo mode: no audio was generated and nothing was saved or sent.',
    demo: true,
  };
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return errorResponse(400, 'Invalid JSON body'); }
  if (!body || typeof body !== 'object') return errorResponse(400, 'Invalid JSON body');

  const contactId = typeof body.contactId === 'string' ? body.contactId.trim() : '';
  const script = typeof body.script === 'string' ? body.script.trim() : '';
  const mode = body.mode === 'ae' ? 'ae' : 'sdr';
  if (!contactId) return errorResponse(400, 'contactId is required');
  if (!script) return errorResponse(400, 'script is required');
  if (script.length > MAX_SCRIPT_CHARS) return errorResponse(400, `script must be ${MAX_SCRIPT_CHARS} characters or fewer`);

  if (isDemoRequest(body)) return json(200, demoResult(contactId, script, body.contact));

  try {
    const { contact } = await loadOwnedContactAndDeal(supabase, contactId, user.id);
    if (isDemoRecord(contact)) return json(200, demoResult(contactId, script, contact));

    const result = await runVoiceAgent(contactId, mode, {
      db: supabase,
      userId: user.id,
      talkingPoints: script,
      verbatim: body.verbatim === true,
      generateText: generateTextFor(user.id),
      synthesize: (text) => synthesizeSpeech(text),
    });

    return json(200, {
      contactId,
      script: result.script,
      audioUrl: result.audio ? `data:${result.audio.mimeType};base64,${result.audio.base64}` : undefined,
      jobId: result.job_id,
      status: result.status,
      delivered: false,
      mood: result.mood,
      message: 'Audio generated and saved as a voice job. It has not been sent to the contact: voice delivery needs a configured provider.',
    });
  } catch (e) {
    const status = statusFor(e);
    return failure('voice-agent', e, 'Failed to generate voice message', status);
  }
});
