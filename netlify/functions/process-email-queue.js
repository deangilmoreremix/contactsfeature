const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { sendEmail } = require('./_messaging');
const { injectTracking } = require('./_messaging/tracking');
const { checkOutbound } = require('./_moderation');
const { createLogger, generateCorrelationId } = require('./_logger');

const log = createLogger('process-email-queue');

const BATCH_SIZE = 10;
const MAX_RETRIES = 3;

async function sendEmailViaProvider(email) {
  // Uses the owning user's own provider; throws NO_PROVIDER when none is configured so the
  // email is never marked as sent without actually being delivered.
  const result = await sendEmail(email.user_id, {
    to: email.to_email,
    subject: email.subject,
    html: injectTracking(email.body_html, { emailId: email.id, baseUrl: process.env.URL }),
    text: email.body_text,
    fromEmail: email.from_email || undefined,
  });
  return { provider: result.provider, messageId: result.messageId };
}

/** opts.userId scopes the run to one user's queue (manual trigger); omitted = every user (scheduler). */
async function processQueue(opts = {}) {
  log.setCorrelationId(generateCorrelationId());

  try {
    const now = new Date().toISOString();

    let query = supabase
      .from('emails')
      .select('*, contacts!emails_contact_id_fkey(firstname, name, email, company, deleted_at)')
      .eq('status', 'queued');
    if (opts.userId) query = query.eq('user_id', opts.userId);
    const { data: queuedEmails, error: queueError } = await query
      .or(`scheduled_for.is.null,scheduled_for.lte.${now}`)
      .lt('send_attempts', MAX_RETRIES)
      .order('created_at', { ascending: true })
      .limit(BATCH_SIZE);

    if (queueError) {
      throw new Error(`Failed to query email queue: ${queueError.message}`);
    }

    if (!queuedEmails || queuedEmails.length === 0) {
      return { processed: 0, sent: 0, failed: 0, total: 0, results: [], message: 'No emails in queue' };
    }

    let sent = 0;
    let failed = 0;
    const results = [];

    for (const email of queuedEmails) {
      try {
        // A contact moved to the Trash after this email was queued must not receive it. Park it as a draft (kept, not sent)
        // so it can be reviewed or restored with the contact; no attempt is counted.
        if (email.contacts && email.contacts.deleted_at) {
          await supabase.from('emails').update({
            status: 'draft',
            error_message: 'Contact is in the trash',
            updated_at: new Date().toISOString(),
          }).eq('id', email.id);
          results.push({ emailId: email.id, success: false, skipped: true, reason: 'contact_trashed' });
          continue;
        }

        await supabase.from('emails').update({
          send_attempts: (email.send_attempts || 0) + 1,
          updated_at: new Date().toISOString(),
        }).eq('id', email.id);

        const mod = await checkOutbound({ texts: [email.subject, email.body_text || email.body_html], userId: email.user_id, endpoint: 'process-email-queue' });
        if (!mod.ok) {
          await supabase.from('emails').update({
            status: 'failed',
            error_message: 'Blocked by content moderation',
            updated_at: new Date().toISOString(),
          }).eq('id', email.id);
          results.push({ emailId: email.id, success: false, blocked: true, categories: mod.categories });
          failed++;
          continue;
        }

        const sendResult = await sendEmailViaProvider(email);

        await supabase.from('emails').update({
          status: 'sent',
          sent_at: new Date().toISOString(),
          provider: sendResult.provider,
          message_id: sendResult.messageId || null,
          error_message: null,
          updated_at: new Date().toISOString(),
        }).eq('id', email.id);

        if (email.autopilot_state_id) {
          await supabase.from('autopilot_state').update({
            last_email_sent_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq('id', email.autopilot_state_id);
        }

        await supabase.from('agent_logs').insert({
          contact_id: email.contact_id,
          user_id: email.user_id,
          agent_type: 'email_processor',
          level: 'info',
          message: `Email sent via ${sendResult.provider}`,
          autopilot_state_id: email.autopilot_state_id,
        }).catch(() => {});

        results.push({ emailId: email.id, success: true, provider: sendResult.provider });
        sent++;
      } catch (err) {
        const attempts = (email.send_attempts || 0) + 1;
        // Without a configured provider nothing can ever succeed: park as draft instead of retrying.
        const newStatus = err.code === 'NO_PROVIDER' ? 'draft' : attempts >= MAX_RETRIES ? 'failed' : 'queued';

        await supabase.from('emails').update({
          status: newStatus,
          error_message: err.message,
          updated_at: new Date().toISOString(),
        }).eq('id', email.id);

        await supabase.from('agent_logs').insert({
          contact_id: email.contact_id,
          user_id: email.user_id,
          agent_type: 'email_processor',
          level: 'error',
          message: `Email send failed (attempt ${attempts}/${MAX_RETRIES})`,
          autopilot_state_id: email.autopilot_state_id,
        }).catch(() => {});

        results.push({ emailId: email.id, success: false, retriesLeft: MAX_RETRIES - attempts });
        failed++;
      }
    }

    log.info('Email queue processed', { sent, failed, total: queuedEmails.length });

    return { sent, failed, total: queuedEmails.length, results };
  } catch (err) {
    log.error('Email queue processing failed', { error: err.message });
    throw err;
  }
}

// Manual trigger (authenticated). Scheduled runs use process-email-queue-scheduled.js.
exports.handler = withAuth(async (_event, user) => {
  try {
    const out = await processQueue({ userId: user.id });
    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(out) };
  } catch {
    return errorResponse(500, 'Email queue processing failed');
  }
});
exports.processQueue = processQueue;
