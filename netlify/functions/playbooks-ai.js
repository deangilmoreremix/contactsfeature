// POST { action?: 'generate', contactId?, dealId?, save?: boolean, name?: string, demo? }
//   -> { dealId, contactId, summary, top_scripts: string[], objections: [{objection, response}],
//        followups: [{when, channel, message}], saved?: { id } , demo? }
// POST { action: 'save', name?, playbook, contactId?, dealId? } -> { saved: { id, name } }
// POST { action: 'list' } -> { playbooks: [...] }   (the user's rows in adaptive_playbooks)
// Everything is scoped to the authenticated user. Demo: flagged `demo: true`, no OpenAI call, no DB writes.
const { supabase } = require('./_supabaseClient');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { failure } = require('./_errors');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { isDemoRequest } = require('./_demo');
const { createResponse } = require('./_responses');

const PLAYBOOK_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Why deals like this are won or lost, grounded in the provided data' },
    top_scripts: { type: 'array', items: { type: 'string' }, description: '3-5 ready-to-use talk tracks or email openers' },
    objections: {
      type: 'array',
      items: { type: 'object', properties: { objection: { type: 'string' }, response: { type: 'string' } }, required: ['objection', 'response'] },
    },
    followups: {
      type: 'array',
      items: { type: 'object', properties: { when: { type: 'string' }, channel: { type: 'string' }, message: { type: 'string' } }, required: ['when', 'channel', 'message'] },
    },
  },
  required: ['summary', 'top_scripts', 'objections', 'followups'],
};

const DEMO_PLAYBOOK = {
  demo: true,
  summary: '[Demo content] Deals are won when value is tied to a measurable outcome early and follow-ups stay short.',
  top_scripts: ['[Demo content] "We help teams like yours cut follow-up time in half. Worth 15 minutes this week?"'],
  objections: [{ objection: '[Demo content] "It is too expensive."', response: '[Demo content] Frame cost against hours saved and offer a small pilot.' }],
  followups: [{ when: 'Day 3', channel: 'email', message: '[Demo content] Short check-in with one relevant example.' }],
};

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

const strArr = (v, max) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length <= 4000);
const objArr = (v, max, keys) =>
  Array.isArray(v) && v.length <= max && v.every((x) => x && typeof x === 'object' && keys.every((k) => typeof x[k] === 'string' && x[k].length <= 4000));

function validPlaybook(p) {
  return !!p && typeof p === 'object' && typeof p.summary === 'string' && p.summary.length <= 8000 &&
    strArr(p.top_scripts, 20) && objArr(p.objections, 30, ['objection', 'response']) && objArr(p.followups, 30, ['when', 'channel', 'message']);
}

/** Returns `id` only when it is a UUID of a row the user owns; anything else is dropped (never trusted from the client). */
async function ownedIdOrNull(table, id, userId) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const { data, error } = await supabase.from(table).select('id').eq('id', id).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data ? data.id : null;
}

async function savePlaybook(user, { name, playbook, contactId, dealId, contact }) {
  const safeContactId = await ownedIdOrNull('contacts', contactId, user.id);
  const safeDealId = await ownedIdOrNull('deals', dealId, user.id);
  const row = {
    user_id: user.id,
    name: String(name || (contact && contact.company ? `Playbook: ${contact.company}` : 'AI Playbook')).slice(0, 200),
    description: String(playbook.summary).slice(0, 2000),
    deal_type: null,
    industry: (contact && contact.industry) || null,
    deal_size: null,
    phases: [
      { name: 'Top Scripts', items: playbook.top_scripts },
      { name: 'Objections & Responses', items: playbook.objections },
      { name: 'Follow-Up Patterns', items: playbook.followups },
    ],
    triggers: { contactId: safeContactId, dealId: safeDealId },
    success_metrics: {},
    ai_generated: true,
  };
  const { data, error } = await supabase.from('adaptive_playbooks').insert(row).select('id, name').maybeSingle();
  if (error || !data) throw error || new Error('Failed to save playbook: no row returned');
  return data;
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  const action = body.action || 'generate';
  if (!['generate', 'save', 'list'].includes(action)) return errorResponse(400, 'Unknown action');

  try {
    if (action === 'list') {
      if (isDemoRequest(body)) return ok({ demo: true, playbooks: [] });
      const { data, error } = await supabase
        .from('adaptive_playbooks')
        .select('id, name, description, industry, phases, triggers, ai_generated, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) return errorResponse(500, 'Failed to load playbooks');
      return ok({ playbooks: data || [] });
    }

    if (action === 'save') {
      if (isDemoRequest(body)) return ok({ demo: true, saved: null });
      if (!validPlaybook(body.playbook)) return errorResponse(400, 'playbook must contain summary, top_scripts, objections and followups');
      const saved = await savePlaybook(user, { name: body.name, playbook: body.playbook, contactId: body.contactId, dealId: body.dealId });
      return ok({ saved });
    }

    // generate
    const { contactId, dealId } = body;
    const demo = isDemoRequest(body);
    if (!contactId && !dealId && !demo) return errorResponse(400, 'contactId or dealId is required');
    if (demo) return ok({ ...DEMO_PLAYBOOK, contactId: contactId || null, dealId: dealId || null });

    let deal = null;
    if (dealId) {
      const { data, error } = await supabase.from('deals').select('*').eq('id', dealId).eq('user_id', user.id).maybeSingle();
      if (error) return errorResponse(500, 'Failed to load deal');
      if (!data) return errorResponse(404, 'Deal not found');
      if (contactId && data.contact_id && data.contact_id !== contactId) return errorResponse(400, 'Deal does not belong to this contact');
      deal = data;
    }
    const effectiveContactId = contactId || (deal && deal.contact_id);
    let contact = null;
    if (effectiveContactId) {
      const { data, error } = await supabase.from('contacts').select('*').eq('id', effectiveContactId).eq('user_id', user.id).maybeSingle();
      if (error) return errorResponse(500, 'Failed to load contact');
      if (!data) return errorResponse(404, 'Contact not found');
      contact = data;
    }

    const { data: history } = await supabase
      .from('deals')
      .select('stage, value, created_at')
      .eq('user_id', user.id)
      .in('stage', ['closed_won', 'closed_lost', 'won', 'lost'])
      .order('created_at', { ascending: false })
      .limit(25);

    const prompt = `Build a sales playbook for this prospect/deal. Use ONLY the data below; where the data is thin, say so in the summary instead of inventing facts or statistics.

Contact:
${JSON.stringify(contact, null, 2)}

Deal:
${JSON.stringify(deal, null, 2)}

The user's recent closed deals (stage/value only):
${JSON.stringify(history || [], null, 2)}

Provide: a short summary of why deals like this are won or lost, 3-5 top scripts, the likely objections with responses, and a follow-up cadence.`;

    const result = await createResponse({
      userId: user.id,
      tier: 'thinking',
      instructions: 'You are a sales enablement strategist for a solo founder. Be concrete, concise and honest about what the data does not show.',
      input: prompt,
      jsonSchema: { name: 'sales_playbook', schema: PLAYBOOK_SCHEMA },
      maxOutputTokens: 8000,
    });
    const playbook = result.json;
    const payload = {
      contactId: contact ? contact.id : null,
      dealId: deal ? deal.id : null,
      summary: playbook.summary,
      top_scripts: playbook.top_scripts,
      objections: playbook.objections,
      followups: playbook.followups,
    };
    if (body.save === true) {
      payload.saved = await savePlaybook(user, { name: body.name, playbook: payload, contactId: payload.contactId, dealId: payload.dealId, contact });
    }
    return ok(payload);
  } catch (err) {
    return failure('playbooks-ai', err, 'Playbooks request failed');
  }
}, { free: (b) => b.action === 'list' || b.action === 'save' });
