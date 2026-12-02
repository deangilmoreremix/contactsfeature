/**
 * memory-get: returns the short / mid / long-term agent memory of one contact.
 *
 * POST { contactId: uuid, demo?: true }
 * 200  { contactId, memory: { short: Entry[], mid: Entry[], long: Entry[] }, demo? }
 *      Entry = { id, memory_type, data, updated_at }
 * Tables: contacts (ownership, user_id), agent_memory (read only).
 */
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { supabase } = require('./_supabaseClient');
const { isDemoRequest } = require('./_demo');
const { loadAgentMemory } = require('../../lib/memory/loadMemory');
const { loadOwnedContactAndDeal, isDemoRecord } = require('../../lib/memory/contactAccess');

const json = (statusCode, body) => ({ statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) });

function statusFor(e) {
  if (e && (e.name === 'AccessError') && e.statusCode) return e.statusCode;
  return 500;
}

function demoMemory(contactId) {
  const now = new Date().toISOString();
  return {
    contactId,
    memory: {
      short: [{ id: 'demo-short', memory_type: 'short', updated_at: now, data: { demo: true, last_message: 'Demo data: sent a short intro email about pricing.', last_agent: 'demo', last_channel: 'email' } }],
      mid: [{ id: 'demo-mid', memory_type: 'mid', updated_at: now, data: { demo: true, objection_patterns: ['Demo data: budget timing'], tone_preferences: ['Demo data: concise'] } }],
      long: [{ id: 'demo-long', memory_type: 'long', updated_at: now, data: { demo: true, history_summary: 'Demo data: engaged lead, two calls so far.' } }],
    },
    demo: true,
  };
}

exports.handler = withAuth(async (event, user) => {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return errorResponse(400, 'Invalid JSON body'); }
  if (!body || typeof body !== 'object') return errorResponse(400, 'Invalid JSON body');

  const contactId = typeof body.contactId === 'string' ? body.contactId.trim() : '';
  if (!contactId) return errorResponse(400, 'contactId is required');

  if (isDemoRequest(body)) return json(200, demoMemory(contactId));

  try {
    const { contact } = await loadOwnedContactAndDeal(supabase, contactId, user.id);
    if (isDemoRecord(contact)) return json(200, demoMemory(contactId));

    const memory = await loadAgentMemory(contactId, supabase, true);
    const pick = (rows) => rows.map((r) => ({ id: r.id, memory_type: r.memory_type, data: r.data, updated_at: r.updated_at }));
    return json(200, { contactId, memory: { short: pick(memory.short), mid: pick(memory.mid), long: pick(memory.long) } });
  } catch (e) {
    const status = statusFor(e);
    if (status === 500) console.error('[memory-get] error:', e);
    return errorResponse(status, status === 500 ? `Failed to load memory: ${e.message}` : e.message);
  }
});
