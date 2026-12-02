const crypto = require('crypto');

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
 *   - an HMAC-SHA256 (hex) of the raw body in `x-webhook-signature` / `x-agentmail-signature`
 *     (optionally prefixed with `sha256=`).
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
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    if (safeEqual(String(sig).replace(/^sha256=/, ''), expected)) return { ok: true };
  }
  return { ok: false, statusCode: 401, error: 'Invalid webhook signature' };
}

module.exports = { verifyWebhook };
