// POST { action: 'list' } -> { skills: [{ id, description }] }
// POST { action?: 'run', skillId, contactId, dealId?, lastMessage?, extra?, demo? }
//   -> { skillId, contactId, dealId, result, demo? }
// The contact (and deal) must belong to the authenticated user. AI runs through the OpenAI Responses API only.
// Demo (body.demo === true or a mock contact): flagged `demo: true`, no OpenAI call, no DB access.
const { supabase } = require('./_supabaseClient');
const { failure } = require('./_errors');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { isDemoRequest } = require('./_demo');
const responses = require('./_responses');
const { createResponsesAI } = require('../../lib/skills/ai');
const { isSkillId, listSkillMeta } = require('../../lib/skills/registry');
const { runSkill } = require('../../lib/skills/runSkill');
const { demoSkillOutput } = require('../../lib/skills/demo');

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

exports.handler = withAuthQuota(async (event, user) => {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return errorResponse(400, 'Invalid JSON body');
  }

  const action = body.action || 'run';
  if (action === 'list') return ok({ skills: listSkillMeta() });
  if (action !== 'run') return errorResponse(400, 'Unknown action');

  const { skillId, contactId, dealId } = body;
  if (!skillId || typeof skillId !== 'string') return errorResponse(400, 'skillId is required');
  if (!isSkillId(skillId)) return errorResponse(400, `Unknown skill: ${skillId}`);
  const demo = isDemoRequest(body);
  if (!contactId && !demo) return errorResponse(400, 'contactId is required');
  if (body.lastMessage !== undefined && body.lastMessage !== null && typeof body.lastMessage !== 'string') {
    return errorResponse(400, 'lastMessage must be a string');
  }

  if (demo) {
    return ok({ skillId, contactId: contactId || 'demo', dealId: dealId || null, result: demoSkillOutput(skillId, body.contact), demo: true });
  }

  try {
    const { data: contact, error: contactError } = await supabase
      .from('contacts')
      .select('*')
      .eq('id', contactId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (contactError) return errorResponse(500, 'Failed to load contact');
    if (!contact) return errorResponse(404, 'Contact not found');

    let dealQuery = supabase.from('deals').select('*').eq('user_id', user.id).eq('contact_id', contact.id);
    if (dealId) dealQuery = dealQuery.eq('id', dealId);
    const { data: deal } = await dealQuery.order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (dealId && !deal) return errorResponse(404, 'Deal not found');

    const output = await runSkill(skillId, {
      contact,
      deal: deal || null,
      lastMessage: typeof body.lastMessage === 'string' ? body.lastMessage.slice(0, 4000) : null,
      extra: body.extra && typeof body.extra === 'object' ? body.extra : undefined,
      ai: createResponsesAI(responses, { userId: user.id }),
    });
    return ok({ skillId, contactId: contact.id, dealId: deal ? deal.id : null, result: output.output });
  } catch (err) {
    return failure('skills-api', err, 'Skill failed');
  }
}, { free: (b) => b.action === 'list' });
