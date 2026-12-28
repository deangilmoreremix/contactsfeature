const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const crypto = require('crypto');
const { sendEmailViaProvider, getUserEmail, NoProviderError, EmailProviderError } = require('./_emailProvider');
const { createLogger, generateCorrelationId } = require('./_logger');

const log = createLogger('process-email-queue');

const BATCH_SIZE = 10;
const MAX_RETRIES = 3;


/** Best-effort log row. Supabase query builders are thenables without .catch(). */
async function logAgent(row) {
  try {
    const { error } = await supabase.from('agent_logs').insert(row);
    if (error) log.warn('agent_logs insert failed', { error: error.message });
  } catch (err) {
    log.warn('agent_logs insert threw', { error: err.message });
  }
}

/**
 * Send queued emails. Every message goes out through its OWNER's own connected provider (BYOK);
 * there is no platform email key.
 *
 * - Signed-in user: processes only that user's queued emails. If they have not connected email the
 *   call answers 428 { code: 'email_key_required' } and leaves the queue untouched.
 * - Scheduler: a request carrying `x-queue-secret` equal to EMAIL_QUEUE_SECRET (24+ chars) processes
 *   every owner's queue, each with that owner's key. An owner without a connection has their
 *   message marked failed (it will not fix itself on retry).
 */
async function processQueue({ ownerId } = {}) {
  const now = new Date().toISOString();

  let query = supabase
    .from('emails')
    .select('*, cf_contacts!emails_contact_id_fkey(firstname, name, email, company)')
    .eq('status', 'queued')
    .or(`scheduled_for.is.null,scheduled_for.lte.${now}`)
    .lt('send_attempts', MAX_RETRIES)
    .order('created_at', { ascending: true })
    .limit(BATCH_SIZE);
  if (ownerId) query = query.eq('user_id', ownerId);

  const { data: queuedEmails, error: queueError } = await query;
  if (queueError) throw new Error(`Failed to query email queue: ${queueError.message}`);
  if (!queuedEmails || queuedEmails.length === 0) {
    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify({ processed: 0, message: 'No emails in queue' }) };
  }

  // One key lookup per owner per run.
  const configs = new Map();
  const configFor = async (userId) => {
    if (!configs.has(userId)) {
      configs.set(
        userId,
        getUserEmail(userId).then(
          (cfg) => ({ cfg }),
          (err) => ({ err })
        )
      );
    }
    return configs.get(userId);
  };

  let sent = 0;
  let failed = 0;
  const results = [];

  for (const email of queuedEmails) {
    const { cfg, err: cfgErr } = email.user_id ? await configFor(email.user_id) : { err: new NoProviderError() };

    if (cfgErr) {
      if (ownerId && cfgErr instanceof NoProviderError) {
        return {
          statusCode: 428,
          headers: CORS_HEADERS,
          body: JSON.stringify({ error: cfgErr.publicMessage, code: cfgErr.code }),
        };
      }
      const message = cfgErr instanceof NoProviderError ? cfgErr.publicMessage : 'Could not load email settings';
      await supabase.from('emails').update({ status: 'failed', error_message: message, updated_at: new Date().toISOString() }).eq('id', email.id);
      results.push({ emailId: email.id, success: false, error: message });
      failed++;
      continue;
    }

    try {
      await supabase.from('emails').update({
        send_attempts: (email.send_attempts || 0) + 1,
        updated_at: new Date().toISOString(),
      }).eq('id', email.id);

      const sendResult = await sendEmailViaProvider(email, cfg);

      await supabase.from('emails').update({
        status: 'sent',
        sent_at: new Date().toISOString(),
        from_email: cfg.fromEmail,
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

      await logAgent({
        contact_id: email.contact_id,
        user_id: email.user_id,
        agent_type: 'email_processor',
        level: 'info',
        message: `Email sent via ${sendResult.provider}`,
        autopilot_state_id: email.autopilot_state_id,
      });

      results.push({ emailId: email.id, success: true, provider: sendResult.provider });
      sent++;
    } catch (err) {
      const attempts = (email.send_attempts || 0) + 1;
      // A rejected key will not fix itself on retry; other provider/network errors may.
      const permanent = err instanceof NoProviderError || (err instanceof EmailProviderError && err.keyRejected);
      const newStatus = permanent || attempts >= MAX_RETRIES ? 'failed' : 'queued';
      const message = err instanceof NoProviderError || err instanceof EmailProviderError ? err.publicMessage : 'Email send failed';

      await supabase.from('emails').update({
        status: newStatus,
        error_message: message,
        updated_at: new Date().toISOString(),
      }).eq('id', email.id);

      await logAgent({
        contact_id: email.contact_id,
        user_id: email.user_id,
        agent_type: 'email_processor',
        level: 'error',
        message: `Email send failed (attempt ${attempts}/${MAX_RETRIES})`,
        autopilot_state_id: email.autopilot_state_id,
      });

      results.push({ emailId: email.id, success: false, retriesLeft: Math.max(0, MAX_RETRIES - attempts) });
      failed++;
    }
  }

  log.info('Email queue processed', { sent, failed, total: queuedEmails.length });
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify({ sent, failed, total: queuedEmails.length, results }) };
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const userHandler = withAuth(async (event, user) => {
  log.setCorrelationId(generateCorrelationId());
  try {
    return await processQueue({ ownerId: user.id });
  } catch (err) {
    log.error('Email queue processing failed', { error: err.message });
    return errorResponse(500, 'Email queue processing failed');
  }
});

exports.processQueue = processQueue;
exports.handler = async (event) => {
  const secret = process.env.EMAIL_QUEUE_SECRET;
  const given = event.headers && (event.headers['x-queue-secret'] || event.headers['X-Queue-Secret']);
  if (secret && secret.length >= 24 && given && safeEqual(given, secret)) {
    if (event.httpMethod !== 'POST') return errorResponse(405, 'Method not allowed');
    log.setCorrelationId(generateCorrelationId());
    try {
      return await processQueue({});
    } catch (err) {
      log.error('Email queue processing failed', { error: err.message });
      return errorResponse(500, 'Email queue processing failed');
    }
  }
  return userHandler(event);
};
