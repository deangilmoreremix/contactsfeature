/**
 * Email delivery with the signed-in user's own provider account (BYOK): Resend or SendGrid.
 *
 * - getUserEmail(userId): load + decrypt the caller's provider, API key and sender. Throws
 *   NoProviderError (428, code email_key_required) when the user has not connected email.
 * - sendEmailViaProvider(email, cfg): deliver one message with that config. It never reports a
 *   message as sent when nothing was delivered, and never puts the API key in an error.
 * - verifyProviderKey(provider, apiKey): check a key with the provider before it is saved.
 *
 * There is no platform-wide key: RESEND_API_KEY / SENDGRID_API_KEY / FROM_EMAIL are not read.
 */
const { fetchWithTimeout } = require('./_fetchWithRetry');
const { encryptKey, decryptKey } = require('./_userKey');

const PROVIDERS = ['resend', 'sendgrid'];

class NoProviderError extends Error {
  constructor(message = 'Connect your email in Settings to send email') {
    super(message);
    this.name = 'NoProviderError';
    this.status = 428;
    this.publicMessage = message;
    this.code = 'email_key_required';
  }
}

/** The provider answered but refused the request (bad key, unverified sender, rate limit...). */
class EmailProviderError extends Error {
  constructor(message, { keyRejected = false, status = 502 } = {}) {
    super(message);
    this.name = 'EmailProviderError';
    this.status = status;
    this.publicMessage = message;
    this.keyRejected = keyRejected;
  }
}

/** Domain separation: an email ciphertext can never be decrypted as an OpenAI key, or vice versa. */
const aad = (userId) => `email:${userId}`;
const encryptEmailKey = (apiKey, userId) => encryptKey(apiKey, aad(userId));
const decryptEmailKey = (ciphertext, userId) => decryptKey(ciphertext, aad(userId));

async function getUserEmail(userId, client) {
  const db = client || require('./_supabaseClient').supabase;
  const [{ data: keyRow, error: keyErr }, { data: settings, error: setErr }] = await Promise.all([
    db.from('user_email_keys').select('ciphertext').eq('user_id', userId).maybeSingle(),
    db.from('user_email_settings').select('provider, from_email, from_name').eq('user_id', userId).maybeSingle(),
  ]);
  if (keyErr || setErr) throw new Error('Could not load email settings');
  if (!keyRow || !keyRow.ciphertext || !settings || !PROVIDERS.includes(settings.provider)) {
    throw new NoProviderError();
  }
  let apiKey;
  try {
    apiKey = decryptEmailKey(keyRow.ciphertext, userId);
  } catch {
    throw new NoProviderError('Your saved email key could not be read. Please connect your email again in Settings.');
  }
  return {
    provider: settings.provider,
    apiKey,
    fromEmail: settings.from_email,
    fromName: settings.from_name || '',
  };
}

/** One-line header-safe display name. */
const safeName = (s) => String(s || '').replace(/[\r\n<>"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/** Pull a short human message out of a provider error body, with the key scrubbed. */
async function providerMessage(response, apiKey) {
  let text = '';
  try {
    const data = await response.json();
    text =
      (data && (data.message || (Array.isArray(data.errors) && data.errors[0] && data.errors[0].message))) || '';
  } catch {
    text = '';
  }
  text = String(text).split(apiKey).join('[redacted]').replace(/\s+/g, ' ').trim().slice(0, 200);
  return text;
}

async function failFromResponse(provider, response, apiKey) {
  const label = provider === 'resend' ? 'Resend' : 'SendGrid';
  if (response.status === 401 || response.status === 403) {
    const detail = await providerMessage(response, apiKey);
    // 403 is also how both providers report an unverified sender/domain.
    const isSender = response.status === 403 && /verif|domain|sender|from/i.test(detail);
    throw new EmailProviderError(
      isSender
        ? `${label} rejected the sender address: ${detail}`
        : `${label} rejected your API key. Reconnect your email in Settings.`,
      { keyRejected: !isSender }
    );
  }
  if (response.status === 429) throw new EmailProviderError(`${label} rate limit reached. Try again shortly.`);
  const detail = await providerMessage(response, apiKey);
  throw new EmailProviderError(`${label} could not send the email${detail ? `: ${detail}` : ''}`);
}

/** email: { to_email, subject, body_html?, body_text? }; cfg from getUserEmail. */
async function sendEmailViaProvider(email, cfg) {
  if (!cfg || !PROVIDERS.includes(cfg.provider) || !cfg.apiKey || !cfg.fromEmail) throw new NoProviderError();
  const fromName = safeName(cfg.fromName);

  if (cfg.provider === 'resend') {
    const response = await fetchWithTimeout(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: fromName ? `${fromName} <${cfg.fromEmail}>` : cfg.fromEmail,
          to: [email.to_email],
          subject: email.subject,
          html: email.body_html,
          text: email.body_text,
        }),
      },
      15000
    );
    if (!response.ok) await failFromResponse('resend', response, cfg.apiKey);
    const result = await response.json().catch(() => ({}));
    return { provider: 'resend', messageId: result.id || '' };
  }

  const response = await fetchWithTimeout(
    'https://api.sendgrid.com/v3/mail/send',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: email.to_email }] }],
        from: fromName ? { email: cfg.fromEmail, name: fromName } : { email: cfg.fromEmail },
        subject: email.subject,
        content: [
          { type: 'text/plain', value: email.body_text || email.body_html },
          { type: 'text/html', value: email.body_html || email.body_text },
        ],
      }),
    },
    15000
  );
  if (!response.ok) await failFromResponse('sendgrid', response, cfg.apiKey);
  return { provider: 'sendgrid', messageId: response.headers.get('x-message-id') || '' };
}

/**
 * Check a key with the provider before saving it.
 * Returns { ok: true } or { ok: false, status, message }. The key is never echoed.
 */
async function verifyProviderKey(provider, apiKey, fetchImpl = fetch) {
  const unreachable = { ok: false, status: 502, message: 'Could not reach the email provider to verify the key. Try again.' };
  try {
    if (provider === 'resend') {
      const res = await fetchImpl('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${apiKey}` } });
      if (res.ok) return { ok: true };
      // A "sending access" key cannot list domains but is exactly what we need.
      if (res.status === 401 || res.status === 403) {
        const body = await res.json().catch(() => ({}));
        if (body && body.name === 'restricted_api_key') return { ok: true };
        return { ok: false, status: 400, message: 'Resend rejected this key. Check it and try again.' };
      }
      return { ok: false, status: 502, message: 'Could not verify the key with Resend. Try again.' };
    }
    const res = await fetchImpl('https://api.sendgrid.com/v3/scopes', { headers: { Authorization: `Bearer ${apiKey}` } });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 400, message: 'SendGrid rejected this key. Check it and try again.' };
    }
    if (!res.ok) return { ok: false, status: 502, message: 'Could not verify the key with SendGrid. Try again.' };
    const data = await res.json().catch(() => ({}));
    const scopes = Array.isArray(data.scopes) ? data.scopes : [];
    if (!scopes.includes('mail.send')) {
      return { ok: false, status: 400, message: 'This SendGrid key does not have the "Mail Send" permission.' };
    }
    return { ok: true };
  } catch {
    return unreachable;
  }
}

module.exports = {
  PROVIDERS,
  NoProviderError,
  EmailProviderError,
  encryptEmailKey,
  decryptEmailKey,
  getUserEmail,
  sendEmailViaProvider,
  verifyProviderKey,
};
