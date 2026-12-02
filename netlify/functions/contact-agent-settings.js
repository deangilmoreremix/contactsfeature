const { supabase } = require('./_supabaseClient');
const { serverError, failure } = require('./_errors');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { PERSONA_IDS } = require('./_personas');
const { UUID_RE, parseJsonBody } = require('./_agentCatalog');

const FOLLOWUP_MODES = ['manual', 'reply-only', '2-step', '5-step'];
const COLUMNS = 'id, contact_id, persona_id, followup_mode, is_enabled, notes';

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

async function findOwnedContact(contactId, userId) {
  const { data, error } = await supabase.from('contacts').select('id').eq('id', contactId).eq('user_id', userId).maybeSingle();
  if (error) return { error: serverError('contact-agent-settings', error, { message: 'Failed to verify contact' }) };
  if (!data) return { error: errorResponse(404, 'Contact not found') };
  return { contact: data };
}

async function findSettings(contactId) {
  return supabase.from('contact_agent_settings').select(COLUMNS).eq('contact_id', contactId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
}

/**
 * POST semantics (the only method withAuth allows):
 *   {action:'get',  contactId}                                          -> {settings: row | null}
 *   {action:'save', contactId, personaId, followupMode?, isEnabled?, notes?} -> {settings: row}
 * `action` defaults to 'save' when personaId is present, otherwise 'get'.
 * Ownership: the contact must belong to the authenticated user (contacts.user_id).
 */
exports.handler = withAuth(async (event, user) => {
  const body = parseJsonBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  const { contactId } = body;
  if (typeof contactId !== 'string' || !UUID_RE.test(contactId)) return errorResponse(400, 'contactId must be a valid contact UUID');
  const action = body.action || (body.personaId !== undefined ? 'save' : 'get');
  if (action !== 'get' && action !== 'save') return errorResponse(400, 'action must be "get" or "save"');

  try {
    const owned = await findOwnedContact(contactId, user.id);
    if (owned.error) return owned.error;

    if (action === 'get') {
      const { data, error } = await findSettings(contactId);
      if (error) return serverError('contact-agent-settings', error, { message: 'Failed to load settings' });
      return ok({ settings: data || null });
    }

    if (typeof body.personaId !== 'string' || !PERSONA_IDS.includes(body.personaId)) return errorResponse(400, 'personaId is not a known persona');
    const followupMode = body.followupMode === undefined ? 'manual' : body.followupMode;
    if (!FOLLOWUP_MODES.includes(followupMode)) return errorResponse(400, `followupMode must be one of ${FOLLOWUP_MODES.join(', ')}`);
    if (body.isEnabled !== undefined && typeof body.isEnabled !== 'boolean') return errorResponse(400, 'isEnabled must be a boolean');
    if (body.notes != null && (typeof body.notes !== 'string' || body.notes.length > 5000)) return errorResponse(400, 'notes must be a string of at most 5000 characters');

    const fields = {
      persona_id: body.personaId,
      followup_mode: followupMode,
      is_enabled: body.isEnabled === true,
      notes: body.notes ?? null,
      updated_at: new Date().toISOString(),
    };

    const { data: existing, error: findError } = await findSettings(contactId);
    if (findError) return serverError('contact-agent-settings', findError, { message: 'Failed to load settings' });

    const write = existing
      ? await supabase.from('contact_agent_settings').update(fields).eq('id', existing.id).select(COLUMNS).maybeSingle()
      : await supabase.from('contact_agent_settings').insert({ ...fields, contact_id: contactId, user_id: user.id }).select(COLUMNS).maybeSingle();
    if (write.error) return serverError('contact-agent-settings', write.error, { message: 'Failed to save settings' });
    return ok({ settings: write.data });
  } catch (err) {
    return failure('contact-agent-settings', err, 'Failed to process settings');
  }
});
