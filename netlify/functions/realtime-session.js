/**
 * realtime-session: mints a short-lived OpenAI Realtime client secret so the
 * browser can open the realtime WebSocket without ever holding the API key.
 * Body: {} (ignored). Response: { clientSecret, expiresAt, model }
 *
 * The realtime/voice model is separate from the GPT-5.2 text models; override it
 * with SMARTCRM_REALTIME_MODEL.
 */
const { withAiAuth } = require('./_auth');
const { json, errorResponse, AiError } = require('./_aiJson');

const REALTIME_MODEL = () => process.env.SMARTCRM_REALTIME_MODEL || 'gpt-realtime';

const handler = async () => {
  try {
    const { apiKey } = require('./_userKey').currentAi();

    const model = REALTIME_MODEL();
    let res;
    try {
      // The beta /v1/realtime/sessions endpoint is gone; the GA endpoint mints the browser secret.
      res = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: { type: 'realtime', model } }),
      });
    } catch (err) {
      throw new AiError(502, 'AI provider unreachable', err);
    }
    if (!res.ok) {
      console.error('Realtime session failed', res.status);
      throw new AiError(502, 'AI provider request failed');
    }

    const data = await res.json();
    if (!data || !data.value) throw new AiError(502, 'AI provider returned no session token');
    return json(200, { clientSecret: data.value, expiresAt: data.expires_at || null, model });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
