const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { fetchWithTimeout } = require('./_fetchWithRetry');
const { createLogger, generateCorrelationId } = require('./_logger');

const { serverError } = require('./_errors');
const log = createLogger('process-email-queue');

const BATCH_SIZE = 10;
const MAX_RETRIES = 3;
const STUCK_SENDING_MINUTES = 15;

function stripLineBreaks(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

/** Exported for tests: lower-case comparison of the stored recipient with the owning contact's address. */
function recipientMatches(email, contact) {
  const to = String((email && email.to_email) || '').trim().toLowerCase();
  const own = String((contact && contact.email) || '').trim().toLowerCase();
  return !!to && !!own && to === own;
}

async function sendEmailViaProvider(email) {
  const resendKey = process.env.RESEND_API_KEY;
  const sendgridKey = process.env.SENDGRID_API_KEY;
  const fromEmail = process.env.SDR_FROM_EMAIL || process.env.FROM_EMAIL || 'noreply@smartcrm.app';
  const fromName = process.env.SDR_FROM_NAME || 'SmartCRM';

  if (resendKey) {
    const response = await fetchWithTimeout(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
          // Same email id => Resend de-duplicates a retried request instead of sending twice.
          'Idempotency-Key': `smartcrm-email-${email.id}`,
        },
        body: JSON.stringify({
          from: `${fromName} <${fromEmail}>`,
          to: [email.to_email],
          subject: stripLineBreaks(email.subject),
          html: email.body_html,
          text: email.body_text,
        }),
      },
      15000
    );

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Resend API error: ${response.status}`);
    }

    const result = await response.json();
    return { provider: 'resend', messageId: result.id };
  }

  if (sendgridKey) {
    const response = await fetchWithTimeout(
      'https://api.sendgrid.com/v3/mail/send',
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${sendgridKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: email.to_email }] }],
          from: { email: fromEmail, name: fromName },
          subject: stripLineBreaks(email.subject),
          custom_args: { smartcrm_email_id: String(email.id) },
          content: [
            { type: 'text/plain', value: email.body_text || email.body_html },
            { type: 'text/html', value: email.body_html || email.body_text },
          ],
        }),
      },
      15000
    );

    if (!response.ok) {
      throw new Error(`SendGrid API error: ${response.status}`);
    }

    const messageId = response.headers.get('x-message-id') || '';
    return { provider: 'sendgrid', messageId };
  }

  // Never mark an email as sent when nothing actually sent it.
  throw new Error('No email provider configured (set RESEND_API_KEY or SENDGRID_API_KEY)');
}

exports.handler = withAuth(async (event, user) => {
  log.setCorrelationId(generateCorrelationId());

  try {
    if (!process.env.RESEND_API_KEY && !process.env.SENDGRID_API_KEY) {
      // Leave emails queued rather than burning retries or faking delivery.
      return {
        statusCode: 503,
        headers: CORS_HEADERS,
        body: JSON.stringify({ error: 'No email provider configured. Set RESEND_API_KEY or SENDGRID_API_KEY. Queued emails were not sent.', processed: 0 }),
      };
    }

    const now = new Date().toISOString();

    // Reclaim emails left in 'sending' by a crashed run (the claim is atomic, so a row only gets
    // here if its worker died). Only the caller's own mail. Give up after MAX_RETRIES attempts.
    try {
      const cutoff = new Date(Date.now() - STUCK_SENDING_MINUTES * 60 * 1000).toISOString();
      const { data: stuck } = await supabase
        .from('emails')
        .select('id, send_attempts, contacts!emails_contact_id_fkey!inner(user_id)')
        .eq('contacts.user_id', user.id)
        .eq('status', 'sending')
        .lt('updated_at', cutoff)
        .limit(50);
      for (const row of stuck || []) {
        const exhausted = (row.send_attempts || 0) >= MAX_RETRIES;
        await supabase.from('emails').update({
          status: exhausted ? 'failed' : 'queued',
          error_message: exhausted ? 'Send interrupted and retries exhausted' : 'Send interrupted; re-queued',
          updated_at: new Date().toISOString(),
        }).eq('id', row.id).eq('status', 'sending');
      }
    } catch (reclaimError) {
      log.warn('Could not reclaim stuck emails', { error: reclaimError.message });
    }

    // Only the caller's own emails (ownership via the contact), never other users' queues.
    const { data: queuedEmails, error: queueError } = await supabase
      .from('emails')
      .select('*, contacts!emails_contact_id_fkey!inner(firstname, name, email, company, user_id)')
      .eq('contacts.user_id', user.id)
      .eq('status', 'queued')
      .or(`scheduled_for.is.null,scheduled_for.lte.${now}`)
      .lt('send_attempts', MAX_RETRIES)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE);

    if (queueError) {
      return serverError('process-email-queue', queueError, { message: 'Failed to read the email queue' });
    }

    if (!queuedEmails || queuedEmails.length === 0) {
      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify({ processed: 0, message: 'No emails in queue' }),
      };
    }

    let sent = 0;
    let failed = 0;
    let skipped = 0;
    const results = [];

    for (const email of queuedEmails) {
      const contact = email.contacts;

      // The `emails` table is writable by end users, so the stored recipient is never trusted: it must equal
      // the address of the contact that owns the row, and the row must belong to the caller.
      if (email.user_id && email.user_id !== user.id) { skipped++; continue; }
      if (!recipientMatches(email, contact)) {
        await supabase.from('emails').update({
          status: 'failed',
          error_message: 'recipient mismatch',
          updated_at: new Date().toISOString(),
        }).eq('id', email.id).eq('status', 'queued');
        log.warn('Skipped queued email: recipient mismatch', { emailId: email.id });
        results.push({ emailId: email.id, success: false, error: 'recipient mismatch' });
        failed++;
        continue;
      }

      // Atomic claim: UPDATE ... WHERE id = $1 AND status = 'queued' RETURNING *. Only the run whose update
      // matched a row may send, so concurrent runs can never double-send.
      const attempts = (email.send_attempts || 0) + 1;
      const { data: claimed, error: claimError } = await supabase.from('emails').update({
        status: 'sending',
        send_attempts: attempts,
        updated_at: new Date().toISOString(),
      }).eq('id', email.id).eq('status', 'queued').select();
      if (claimError || !claimed || claimed.length === 0) { skipped++; continue; }

      try {
        const sendResult = await sendEmailViaProvider({ ...email, ...claimed[0], to_email: contact.email });

        await supabase.from('emails').update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          message_id: sendResult.messageId || null,
          error_message: null,
          updated_at: new Date().toISOString(),
        }).eq('id', email.id).eq('status', 'sending');

        if (email.autopilot_state_id) {
          await supabase.from('autopilot_state').update({
            last_email_sent_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq('id', email.autopilot_state_id);
        }

        await supabase.from('agent_logs').insert({
          contact_id: email.contact_id,
          user_id: user.id,
          agent_type: 'email_processor',
          level: 'info',
          message: `Email sent via ${sendResult.provider}`,
          autopilot_state_id: email.autopilot_state_id,
        }).catch(() => {});

        results.push({ emailId: email.id, success: true, provider: sendResult.provider });
        sent++;
      } catch (err) {
        const newStatus = attempts >= MAX_RETRIES ? 'failed' : 'queued';

        await supabase.from('emails').update({
          status: newStatus,
          error_message: String(err.message || 'send failed').slice(0, 200),
          updated_at: new Date().toISOString(),
        }).eq('id', email.id).eq('status', 'sending');

        await supabase.from('agent_logs').insert({
          contact_id: email.contact_id,
          user_id: user.id,
          agent_type: 'email_processor',
          level: 'error',
          message: `Email send failed (attempt ${attempts}/${MAX_RETRIES})`,
          autopilot_state_id: email.autopilot_state_id,
        }).catch(() => {});

        results.push({ emailId: email.id, success: false, retriesLeft: Math.max(0, MAX_RETRIES - attempts) });
        failed++;
      }
    }

    log.info('Email queue processed', { sent, failed, skipped, total: queuedEmails.length });

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({ sent, failed, skipped, total: queuedEmails.length, results }),
    };
  } catch (err) {
    return serverError('process-email-queue', err, { message: 'Email queue processing failed' });
  }
});

exports.recipientMatches = recipientMatches;
