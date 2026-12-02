/**
 * mood-preview: shows which messaging mood the AI will use for a contact (rule-based, no AI call).
 *
 * POST { contactId: uuid, demo?: true }
 * 200  { contactId, mood, reason, contact: {id,name,title,company,industry,status} | null,
 *        deal: {id,stage,value,risk_score,objection_level,stage_stagnation,days_since_reply} | null, demo? }
 * Tables: contacts (ownership, user_id), deals (read only, latest deal of the contact).
 */
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { supabase } = require('./_supabaseClient');
const { isDemoRequest } = require('./_demo');
const { decideMood } = require('../../lib/mood/determineMood');
const { loadOwnedContactAndDeal, isDemoRecord, publicContact, publicDeal } = require('../../lib/memory/contactAccess');

const json = (statusCode, body) => ({ statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) });
const statusFor = (e) => (e && e.name === 'AccessError' && e.statusCode) || 500;

function demoPreview(body, contactId) {
  const c = (body.contact && typeof body.contact === 'object') ? body.contact : {};
  const contact = { id: contactId, name: c.name || 'Demo Contact', title: c.title || 'VP of Sales', company: c.company || 'Demo Co', industry: c.industry || null, status: 'lead' };
  const deal = { id: 'demo-deal', stage: 'proposal', value: 12000, risk_score: 45, objection_level: 3, stage_stagnation: 6, days_since_reply: 4 };
  const { mood, reason } = decideMood(contact, deal);
  return { contactId, mood, reason, contact, deal, demo: true };
}

exports.handler = withAuth(async (event, user) => {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return errorResponse(400, 'Invalid JSON body'); }
  if (!body || typeof body !== 'object') return errorResponse(400, 'Invalid JSON body');

  const contactId = typeof body.contactId === 'string' ? body.contactId.trim() : '';
  if (!contactId) return errorResponse(400, 'contactId is required');

  if (isDemoRequest(body)) return json(200, demoPreview(body, contactId));

  try {
    const { contact, deal } = await loadOwnedContactAndDeal(supabase, contactId, user.id);
    if (isDemoRecord(contact)) return json(200, demoPreview({ contact }, contactId));

    const { mood, reason } = decideMood(contact, deal);
    return json(200, { contactId, mood, reason, contact: publicContact(contact), deal: publicDeal(deal) });
  } catch (e) {
    const status = statusFor(e);
    if (status === 500) console.error('[mood-preview] error:', e);
    return errorResponse(status, status === 500 ? `Failed to compute mood: ${e.message}` : e.message);
  }
});
