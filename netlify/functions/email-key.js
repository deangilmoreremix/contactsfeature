/**
 * email-key: manage the signed-in user's own email provider connection (BYOK).
 *
 * Body: { action: 'status' | 'save' | 'update_sender' | 'remove', provider?, apiKey?, fromEmail?, fromName? }
 *
 * - save: validates the key shape, verifies it with the provider (Resend or SendGrid), encrypts it
 *   with KEY_ENCRYPTION_SECRET (bound to the user) and stores it in user_email_keys. The sender
 *   address is stored in user_email_settings.
 * - update_sender: change the from address/name without re-entering the key.
 * - The plaintext key is NEVER returned, logged, or included in an error message.
 * - Responses expose only { connected, provider, fromEmail, fromName, last4, validatedAt }.
 *
 * The provider only delivers mail from a sender/domain the user has verified in their own account;
 * an unverified sender is reported by the provider when the first message is sent.
 */
const { withAuth, errorResponse, CORS_HEADERS } = require('./_auth');
const { PROVIDERS, encryptEmailKey, verifyProviderKey } = require('./_emailProvider');

const KEY_SHAPES = {
  resend: /^re_[A-Za-z0-9_-]{16,200}$/,
  sendgrid: /^SG\.[A-Za-z0-9_.-]{20,300}$/,
};
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const SAVE_LIMIT = 10;
const SAVE_WINDOW_MS = 10 * 60 * 1000;
const saves = new Map(); // userId -> timestamps (per warm instance; a cheap abuse brake)

const ok = (body) => ({ statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(body) });

function tooManySaves(userId, now = Date.now()) {
  const recent = (saves.get(userId) || []).filter((t) => now - t < SAVE_WINDOW_MS);
  if (recent.length >= SAVE_LIMIT) {
    saves.set(userId, recent);
    return true;
  }
  recent.push(now);
  saves.set(userId, recent);
  return false;
}

const cleanName = (v) => String(v || '').replace(/[\r\n<>"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

async function readStatus(db, userId) {
  const [{ data: keyRow }, { data: settings }] = await Promise.all([
    db.from('user_email_keys').select('user_id').eq('user_id', userId).maybeSingle(),
    db.from('user_email_settings')
      .select('provider, from_email, from_name, key_last4, key_validated_at')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);
  const connected = !!keyRow && !!settings;
  return {
    connected,
    provider: connected ? settings.provider : null,
    fromEmail: connected ? settings.from_email : null,
    fromName: connected ? settings.from_name || '' : null,
    last4: connected ? settings.key_last4 || null : null,
    validatedAt: connected ? settings.key_validated_at || null : null,
    providers: PROVIDERS,
  };
}

function createHandler({ db, fetchImpl } = {}) {
  return async (event, user) => {
    const supabase = db || require('./_supabaseClient').supabase;
    const doFetch = fetchImpl || fetch;

    let body;
    try {
      body = JSON.parse(event.body || '{}');
    } catch {
      return errorResponse(400, 'Invalid JSON body');
    }
    const action = body && body.action;

    try {
      if (action === 'status') return ok(await readStatus(supabase, user.id));

      if (action === 'save') {
        const provider = body.provider;
        if (!PROVIDERS.includes(provider)) return errorResponse(400, 'provider must be "resend" or "sendgrid"');
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!KEY_SHAPES[provider].test(apiKey)) {
          return errorResponse(
            400,
            provider === 'resend'
              ? 'That does not look like a Resend API key (it should start with "re_").'
              : 'That does not look like a SendGrid API key (it should start with "SG.").'
          );
        }
        const fromEmail = typeof body.fromEmail === 'string' ? body.fromEmail.trim() : '';
        if (!EMAIL_RE.test(fromEmail) || fromEmail.length > 254) {
          return errorResponse(400, 'Enter the email address you want to send from.');
        }
        if (tooManySaves(user.id)) return errorResponse(429, 'Too many attempts. Wait a few minutes and try again.');

        const check = await verifyProviderKey(provider, apiKey, doFetch);
        if (!check.ok) return errorResponse(check.status, check.message);

        const now = new Date().toISOString();
        const { error: keyErr } = await supabase
          .from('user_email_keys')
          .upsert({ user_id: user.id, ciphertext: encryptEmailKey(apiKey, user.id), updated_at: now }, { onConflict: 'user_id' });
        if (keyErr) return errorResponse(500, 'Could not save your email connection');

        const { error: setErr } = await supabase.from('user_email_settings').upsert(
          {
            user_id: user.id,
            provider,
            from_email: fromEmail,
            from_name: cleanName(body.fromName),
            key_last4: apiKey.slice(-4),
            key_validated_at: now,
            updated_at: now,
          },
          { onConflict: 'user_id' }
        );
        if (setErr) return errorResponse(500, 'Could not save your email connection');

        return ok(await readStatus(supabase, user.id));
      }

      if (action === 'update_sender') {
        const status = await readStatus(supabase, user.id);
        if (!status.connected) return errorResponse(400, 'Connect your email provider first.');
        const fromEmail = typeof body.fromEmail === 'string' ? body.fromEmail.trim() : '';
        if (!EMAIL_RE.test(fromEmail) || fromEmail.length > 254) {
          return errorResponse(400, 'Enter the email address you want to send from.');
        }
        const { error } = await supabase
          .from('user_email_settings')
          .update({ from_email: fromEmail, from_name: cleanName(body.fromName), updated_at: new Date().toISOString() })
          .eq('user_id', user.id);
        if (error) return errorResponse(500, 'Could not update your sender');
        return ok(await readStatus(supabase, user.id));
      }

      if (action === 'remove') {
        const { error: keyErr } = await supabase.from('user_email_keys').delete().eq('user_id', user.id);
        if (keyErr) return errorResponse(500, 'Could not remove your email connection');
        await supabase.from('user_email_settings').delete().eq('user_id', user.id);
        return ok(await readStatus(supabase, user.id));
      }

      return errorResponse(400, "action must be 'status', 'save', 'update_sender' or 'remove'");
    } catch {
      // Deliberately no err.message: it could carry request context.
      return errorResponse(500, 'Email connection request failed');
    }
  };
}

exports.createHandler = createHandler;
exports._resetRateLimit = () => saves.clear();
exports.handler = withAuth(createHandler());
