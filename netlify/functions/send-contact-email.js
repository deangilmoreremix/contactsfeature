/**
 * send-contact-email: send a templated email to one of the caller's contacts.
 * Body: { contact: { id }, templateId, automationId? }
 *
 * The recipient address and template are read from the database with the
 * caller's JWT (RLS applies), never taken from the request, so this cannot be
 * used to mail arbitrary addresses. Returns 428 (code email_key_required) when the user has not
 * connected instead of reporting a send that did not happen.
 *
 * BYOK: mail goes out through the caller's own Resend/SendGrid account and verified
 * sender (connected in Settings -> Email). No platform email key exists.
 */
const { withAuth } = require('./_auth');
const { getUserClient } = require('./_supabaseClient');
const { sendEmailViaProvider, getUserEmail, NoProviderError, EmailProviderError } = require('./_emailProvider');
const { parseBody, clean, json, errorResponse, AiError } = require('./_aiJson');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Replace {{variable}} placeholders with contact fields. Unknown variables are left empty. */
function render(text, vars) {
  return String(text || '').replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (_, k) => vars[k] ?? '');
}

const handler = async (event, user) => {
  try {
    const body = parseBody(event);
    const contactId = clean(body.contact && body.contact.id, 80);
    const templateId = clean(body.templateId, 80);
    if (!contactId || !templateId) throw new AiError(400, 'contact.id and templateId are required');

    const supabase = getUserClient(event.headers?.authorization || event.headers?.Authorization);

    const { data: contact, error: cErr } = await supabase.from('cf_contacts').select('*').eq('id', contactId).maybeSingle();
    if (cErr) throw new AiError(500, 'Could not load contact', cErr);
    if (!contact) throw new AiError(404, 'Contact not found');
    if (!EMAIL_RE.test(String(contact.email || ''))) throw new AiError(422, 'Contact has no valid email address');

    const { data: template, error: tErr } = await supabase.from('email_templates').select('*').eq('id', templateId).maybeSingle();
    if (tErr) throw new AiError(500, 'Could not load template', tErr);
    if (!template) throw new AiError(404, 'Template not found');

    const full = String(contact.name || [contact.firstName, contact.lastName].filter(Boolean).join(' ') || '');
    const first = String(contact.firstName || contact.first_name || full.split(' ')[0] || '');
    const vars = {
      first_name: first,
      firstName: first,
      name: full,
      full_name: full,
      email: contact.email,
      company: contact.company || '',
      company_name: contact.company || '',
      title: contact.title || '',
    };
    const subject = render(template.subject, vars);
    const text = render(template.body, vars);

    // Resolve the caller's own provider only after the cheap checks, so a missing contact or
    // template never costs a key lookup.
    const cfg = await getUserEmail(user.id);
    const result = await sendEmailViaProvider(
      {
        to_email: contact.email,
        subject,
        body_text: text,
        body_html: esc(text).replace(/\n/g, '<br>'),
      },
      cfg
    );

    const { error: logErr } = await supabase.from('emails').insert({
      user_id: user.id,
      contact_id: contact.id,
      from_email: cfg.fromEmail,
      to_email: contact.email,
      subject,
      body_text: text,
      status: 'sent',
      sent_at: new Date().toISOString(),
      message_id: result.messageId || null,
    });
    if (logErr) console.warn('emails log insert failed', logErr.message);

    return json(200, { success: true, provider: result.provider, messageId: result.messageId || null });
  } catch (err) {
    if (err instanceof NoProviderError) return json(428, { error: err.publicMessage, code: err.code });
    if (err instanceof EmailProviderError) return json(err.status, { error: err.publicMessage, ...(err.keyRejected ? { code: 'email_key_rejected' } : {}) });
    return errorResponse(err);
  }
};

exports.handler = withAuth(handler);
