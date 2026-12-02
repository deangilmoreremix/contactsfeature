const crypto = require('crypto');

const TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

function header(event, name) {
  const h = event.headers || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name);
  return key ? h[key] : undefined;
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * Verify a public webhook request. Fails closed: if no secret is configured the request is rejected.
 * Accepts either
 *   - a shared secret in `x-webhook-secret` / `Authorization: Bearer <secret>`, or
 *   - an HMAC-SHA256 (hex) of `${x-webhook-timestamp}.${raw body}` in `x-webhook-signature` / `x-agentmail-signature`
 *     (optionally prefixed with `sha256=`); the timestamp must be within 5 minutes. Un-timestamped body-only HMACs are
 *     rejected unless WEBHOOK_ALLOW_UNTIMESTAMPED_HMAC=true.
 * secretEnvNames: env var names tried in order (first one that is set is used).
 * Returns { ok: true } or { ok: false, statusCode, error }.
 */
function verifyWebhook(event, secretEnvNames) {
  const names = Array.isArray(secretEnvNames) ? secretEnvNames : [secretEnvNames];
  const secret = names.map((n) => process.env[n]).find(Boolean);
  if (!secret) return { ok: false, statusCode: 401, error: 'Webhook secret is not configured' };

  const shared = header(event, 'x-webhook-secret');
  if (shared && safeEqual(shared, secret)) return { ok: true };

  const auth = header(event, 'authorization');
  if (auth && auth.startsWith('Bearer ') && safeEqual(auth.slice(7), secret)) return { ok: true };

  const sig = header(event, 'x-webhook-signature') || header(event, 'x-agentmail-signature');
  if (sig) {
    let raw = event.body || '';
    if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
    const given = String(sig).replace(/^sha256=/, '');
    const ts = header(event, 'x-webhook-timestamp');

    if (ts !== undefined) {
      // Timestamped HMAC: the signature covers `${timestamp}.${body}` and the timestamp must be fresh (replay window).
      const num = Number(ts);
      if (!Number.isFinite(num)) return { ok: false, statusCode: 401, error: 'Invalid webhook timestamp' };
      const tsMs = num < 1e12 ? num * 1000 : num; // seconds or milliseconds
      if (Math.abs(Date.now() - tsMs) > TIMESTAMP_TOLERANCE_MS) {
        return { ok: false, statusCode: 401, error: 'Webhook timestamp outside the allowed window' };
      }
      const expected = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
      if (safeEqual(given, expected)) return { ok: true };
    } else if (process.env.WEBHOOK_ALLOW_UNTIMESTAMPED_HMAC === 'true') {
      // Legacy providers that cannot send a timestamp (replayable); off by default.
      const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
      if (safeEqual(given, expected)) return { ok: true };
    } else {
      return { ok: false, statusCode: 401, error: 'Missing webhook timestamp' };
    }
  }
  return { ok: false, statusCode: 401, error: 'Invalid webhook signature' };
}

module.exports = { verifyWebhook, TIMESTAMP_TOLERANCE_MS };
