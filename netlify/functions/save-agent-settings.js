const { supabase } = require('./_supabaseClient');
const { serverError, failure } = require('./_errors');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { PERSONA_IDS } = require('./_personas');
const { BUILTIN_AGENTS, UUID_RE, parseJsonBody } = require('./_agentCatalog');

const CHANNEL_KEYS = ['email', 'sms', 'voice', 'linkedin'];
const SKILL_KEYS = ['negotiation', 'objection', 'competitor', 'followup', 'research'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SETTINGS_KEY = 'agent_control';

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

function pickBooleans(value, keys, label) {
  if (value === undefined || value === null) return { value: Object.fromEntries(keys.map((k) => [k, false])) };
  if (typeof value !== 'object' || Array.isArray(value)) return { error: `${label} must be an object` };
  const out = {};
  for (const k of keys) {
    if (value[k] !== undefined && typeof value[k] !== 'boolean') return { error: `${label}.${k} must be a boolean` };
    out[k] = value[k] === true;
  }
  return { value: out };
}

async function isKnownAgent(id) {
  if (BUILTIN_AGENTS.some((a) => a.id === id)) return true;
  if (!UUID_RE.test(id)) {
    // outbound_agents are addressed by key
    const { data } = await supabase.from('outbound_agents').select('key').eq('key', id).maybeSingle();
    return !!data;
  }
  const { data } = await supabase.from('agent_metadata').select('id').eq('id', id).maybeSingle();
  return !!data;
}

function validate(body) {
  const s = {};
  s.autopilotEnabled = body.autopilotEnabled === true;
  if (body.autopilotEnabled !== undefined && typeof body.autopilotEnabled !== 'boolean') return { error: 'autopilotEnabled must be a boolean' };

  s.selectedAgent = typeof body.selectedAgent === 'string' ? body.selectedAgent.trim() : '';
  if (body.selectedAgent != null && typeof body.selectedAgent !== 'string') return { error: 'selectedAgent must be a string' };
  if (s.selectedAgent.length > 100) return { error: 'selectedAgent is too long' };

  s.selectedPersona = typeof body.selectedPersona === 'string' ? body.selectedPersona.trim() : '';
  if (body.selectedPersona != null && typeof body.selectedPersona !== 'string') return { error: 'selectedPersona must be a string' };
  if (s.selectedPersona && !PERSONA_IDS.includes(s.selectedPersona)) return { error: `Unknown persona "${s.selectedPersona}"` };

  const days = body.sequenceLength === undefined || body.sequenceLength === '' ? 30 : Number(body.sequenceLength);
  if (!Number.isInteger(days) || days < 1 || days > 365) return { error: 'sequenceLength must be a whole number of days between 1 and 365' };
  s.sequenceLength = days;

  const channels = pickBooleans(body.channels, CHANNEL_KEYS, 'channels');
  if (channels.error) return channels;
  s.channels = channels.value;
  const skills = pickBooleans(body.skills, SKILL_KEYS, 'skills');
  if (skills.error) return skills;
  s.skills = skills.value;

  s.inbox = typeof body.inbox === 'string' ? body.inbox.trim() : '';
  if (body.inbox != null && typeof body.inbox !== 'string') return { error: 'inbox must be a string' };
  if (s.inbox && (!EMAIL_RE.test(s.inbox) || s.inbox.length > 254)) return { error: 'inbox must be a valid email address' };

  const q = body.quietHours || { start: '20:00', end: '08:00' };
  if (typeof q !== 'object' || !TIME_RE.test(q.start || '') || !TIME_RE.test(q.end || '')) return { error: 'quietHours.start and quietHours.end must be HH:MM' };
  s.quietHours = { start: q.start, end: q.end };
  return { value: s };
}

async function readStoredSettings(userId) {
  const { data, error } = await supabase.from('user_ai_settings').select('settings').eq('user_id', userId).maybeSingle();
  if (error) throw new Error(`Failed to read settings: ${error.message}`);
  return (data && data.settings && typeof data.settings === 'object') ? data.settings : {};
}

/**
 * POST {action:'load'} -> {settings}
 * POST {contactId?, autopilotEnabled, selectedAgent, selectedPersona, sequenceLength, channels, skills, inbox, quietHours}
 * Per-user defaults go to user_ai_settings.settings.agent_control. When contactId is given (and owned by the caller)
 * persona/agent/autopilot are also written to that contact's contact_agent_settings row.
 */
exports.handler = withAuth(async (event, user) => {
  const body = parseJsonBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  try {
    if (body.action === 'load') {
      const stored = await readStoredSettings(user.id);
      return ok({ settings: stored[SETTINGS_KEY] || null });
    }

    const { value: settings, error: validationError } = validate(body);
    if (validationError) return errorResponse(400, validationError);

    if (settings.selectedAgent && !(await isKnownAgent(settings.selectedAgent))) {
      return errorResponse(400, `Unknown agent "${settings.selectedAgent}"`);
    }

    let contactId = null;
    if (body.contactId !== undefined && body.contactId !== null && body.contactId !== '') {
      if (typeof body.contactId !== 'string' || !UUID_RE.test(body.contactId)) return errorResponse(400, 'contactId must be a valid contact UUID');
      const { data: contact, error: contactError } = await supabase
        .from('contacts').select('id').eq('id', body.contactId).eq('user_id', user.id).maybeSingle();
      if (contactError) return serverError('save-agent-settings', contactError, { message: 'Failed to verify contact' });
      if (!contact) return errorResponse(404, 'Contact not found');
      contactId = contact.id;
    }

    const stored = await readStoredSettings(user.id);
    const merged = { ...stored, [SETTINGS_KEY]: { ...settings, updatedAt: new Date().toISOString() } };
    const { error: saveError } = await supabase
      .from('user_ai_settings')
      .upsert({ user_id: user.id, settings: merged, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (saveError) return serverError('save-agent-settings', saveError, { message: 'Failed to save settings' });

    if (contactId) {
      const fields = {
        persona_id: settings.selectedPersona || null,
        agent_id: settings.selectedAgent || null,
        autopilot_enabled: settings.autopilotEnabled,
        updated_at: new Date().toISOString(),
      };
      const { data: existing, error: findError } = await supabase
        .from('contact_agent_settings').select('id').eq('contact_id', contactId)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (findError) return serverError('save-agent-settings', findError, { message: 'Failed to read contact settings' });
      const write = existing
        ? await supabase.from('contact_agent_settings').update(fields).eq('id', existing.id)
        : await supabase.from('contact_agent_settings').insert({ ...fields, contact_id: contactId, user_id: user.id });
      if (write.error) return serverError('save-agent-settings', write.error, { message: 'User defaults were saved but the contact settings failed' });
    }

    return ok({ success: true, scope: contactId ? 'user+contact' : 'user', settings: merged[SETTINGS_KEY] });
  } catch (err) {
    return failure('save-agent-settings', err, 'Failed to save settings');
  }
});
