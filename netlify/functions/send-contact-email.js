const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { UUID_RE, parseJsonBody } = require('./_agentCatalog');
const { isDemoRequest } = require('./_demo');
const { serverError } = require('./_errors');

const MAX_SUBJECT = 998;
const MAX_BODY = 100000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

function contactVariables(contact) {
  const name = contact.name || '';
  const firstName = contact.firstname || name.split(' ')[0] || '';
  return { name, firstName, company: contact.company || '', email: contact.email || '' };
}

/** Replaces {{var}} placeholders; returns the names of placeholders that could not be filled. */
function fillTemplate(text, vars) {
  const missing = new Set();
  const out = String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key) => {
    if (vars[key]) return vars[key];
    missing.add(key);
    return _m;
  });
  return { text: out, missing: [...missing] };
}

/**
 * POST {contactId, subject?, body?, html?, templateId?, automationId?, to?, status?: 'draft'|'queued', scheduledFor?, demo?}
 * Stores the email in `emails` for the authenticated user. It NEVER sends directly: status 'queued' hands the row to
 * process-email-queue.js, which uses Resend/SendGrid when configured. The response therefore always says sent:false.
 * The recipient is always the contact's own address; `to`, when supplied, must match it.
 */
exports.handler = withAuth(async (event, user) => {
  const body = parseJsonBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  if (isDemoRequest(body)) {
    return ok({ success: true, demo: true, sent: false, status: 'demo', emailId: null, message: 'Demo mode: no email was stored or sent.' });
  }

  const { contactId } = body;
  if (typeof contactId !== 'string' || !UUID_RE.test(contactId)) return errorResponse(400, 'contactId must be a valid contact UUID');
  const status = body.status === undefined ? 'draft' : body.status;
  if (status !== 'draft' && status !== 'queued') return errorResponse(400, 'status must be "draft" or "queued"');
  for (const key of ['subject', 'body', 'html', 'to', 'templateId', 'automationId']) {
    if (body[key] != null && typeof body[key] !== 'string') return errorResponse(400, `${key} must be a string`);
  }
  let scheduledFor = null;
  if (body.scheduledFor != null) {
    const d = new Date(body.scheduledFor);
    if (Number.isNaN(d.getTime())) return errorResponse(400, 'scheduledFor must be an ISO date');
    scheduledFor = d.toISOString();
  }

  try {
    const { data: contact, error: contactError } = await supabase
      .from('contacts').select('*').eq('id', contactId).eq('user_id', user.id).maybeSingle();
    if (contactError) return serverError('send-contact-email', contactError, { message: 'Failed to load contact' });
    if (!contact) return errorResponse(404, 'Contact not found');

    if (!contact.email || !EMAIL_RE.test(contact.email)) return errorResponse(422, 'This contact has no valid email address');
    if (body.to && body.to.trim().toLowerCase() !== contact.email.toLowerCase()) {
      return errorResponse(400, 'Emails may only be sent to the contact on file');
    }

    let subject = body.subject;
    let text = body.body;
    if (body.templateId && (!subject || !text)) {
      if (!UUID_RE.test(body.templateId)) return errorResponse(400, 'templateId must be a valid UUID');
      const { data: template, error: templateError } = await supabase
        .from('email_templates').select('id, subject, body, user_id, is_default').eq('id', body.templateId)
        .or(`user_id.eq.${user.id},is_default.eq.true`).maybeSingle();
      if (templateError) return serverError('send-contact-email', templateError, { message: 'Failed to load template' });
      if (!template) return errorResponse(404, 'Template not found');
      subject = subject || template.subject;
      text = text || template.body;
    }
    if (!subject || !subject.trim()) return errorResponse(400, 'subject is required (or a templateId that has one)');
    if (!text || !text.trim()) return errorResponse(400, 'body is required (or a templateId that has one)');

    const vars = contactVariables(contact);
    const filledSubject = fillTemplate(subject, vars);
    const filledBody = fillTemplate(text, vars);
    const missing = [...new Set([...filledSubject.missing, ...filledBody.missing])];
    if (missing.length) return errorResponse(422, `Template variables could not be filled from the contact: ${missing.join(', ')}`);
    if (filledSubject.text.length > MAX_SUBJECT) return errorResponse(400, 'subject is too long');
    if (filledBody.text.length > MAX_BODY) return errorResponse(400, 'body is too long');

    const html = body.html && body.html.trim()
      ? fillTemplate(body.html, vars).text
      : escapeHtml(filledBody.text).replace(/\r?\n/g, '<br>');

    const row = {
      contact_id: contact.id,
      user_id: user.id,
      from_email: process.env.SDR_FROM_EMAIL || process.env.FROM_EMAIL || 'noreply@smartcrm.app',
      to_email: contact.email,
      subject: filledSubject.text.replace(/[\r\n]+/g, ' ').trim(),
      body_text: filledBody.text,
      body_html: html,
      status,
      is_inbound: false,
      agent_type: body.automationId ? 'automation' : 'manual',
      ...(scheduledFor ? { scheduled_for: scheduledFor } : {}),
    };
    const { data: saved, error: insertError } = await supabase.from('emails').insert(row).select('id').maybeSingle();
    if (insertError) return serverError('send-contact-email', insertError, { message: 'Failed to store email' });

    const providerConfigured = !!(process.env.RESEND_API_KEY || process.env.SENDGRID_API_KEY);
    return ok({
      success: true,
      emailId: saved ? saved.id : null,
      status,
      sent: false,
      providerConfigured,
      message: status === 'draft'
        ? 'Saved as a draft. It has not been sent.'
        : providerConfigured
          ? 'Queued. It is sent when the email queue is next processed.'
          : 'Queued, but no email provider (RESEND_API_KEY / SENDGRID_API_KEY) is configured, so it cannot be delivered yet.',
    });
  } catch (err) {
    return serverError('send-contact-email', err, { message: 'Failed to store email' });
  }
});
