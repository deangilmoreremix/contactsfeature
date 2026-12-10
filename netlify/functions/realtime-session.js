/**
 * realtime-session: mints a short-lived OpenAI Realtime client secret so the
 * browser can open the realtime WebSocket without ever holding the API key.
 * Body: {} (ignored). Response: { clientSecret, expiresAt, model }
 *
 * The realtime/voice model is separate from the GPT-5.2 text models; override it
 * with SMARTCRM_REALTIME_MODEL.
 */
const { withAuth } = require('./_auth');
const { json, errorResponse, AiError } = require('./_aiJson');

const REALTIME_MODEL = () => process.env.SMARTCRM_REALTIME_MODEL || 'gpt-4o-realtime-preview';

const handler = async () => {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new AiError(503, 'AI service is not configured');

    const model = REALTIME_MODEL();
    let res;
    try {
      res = await fetch('https://api.openai.com/v1/realtime/sessions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
    } catch (err) {
      throw new AiError(502, 'AI provider unreachable', err);
    }
    if (!res.ok) {
      console.error('Realtime session failed', res.status);
      throw new AiError(502, 'AI provider request failed');
    }

    const data = await res.json();
    const secret = data && data.client_secret;
    if (!secret || !secret.value) throw new AiError(502, 'AI provider returned no session token');
    return json(200, { clientSecret: secret.value, expiresAt: secret.expires_at || null, model });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAuth(handler);
