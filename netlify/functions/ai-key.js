/**
 * ai-key: manage the signed-in user's own OpenAI API key (BYOK).
 *
 * Body: { action: 'status' | 'save' | 'remove' | 'set_model', apiKey?, model? }
 *
 * - save: validates the key shape, verifies it with OpenAI (GET /v1/models), encrypts it with
 *   KEY_ENCRYPTION_SECRET (user id bound as AAD) and stores it in user_ai_keys.
 * - The plaintext key is NEVER returned, logged, or included in an error message.
 * - Responses expose only { hasKey, last4, model, validatedAt }.
 */
const { withAuth, errorResponse, CORS_HEADERS } = require('./_auth');
const { encryptKey, ALLOWED_MODELS, pickModel } = require('./_userKey');

const KEY_RE = /^sk-[A-Za-z0-9_-]{20,300}$/;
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

async function readStatus(db, userId) {
  const [{ data: keyRow }, { data: settings }] = await Promise.all([
    db.from('user_ai_keys').select('user_id').eq('user_id', userId).maybeSingle(),
    db.from('user_ai_settings').select('key_last4, key_validated_at, preferred_model').eq('user_id', userId).maybeSingle(),
  ]);
  return {
    hasKey: !!keyRow,
    last4: keyRow && settings ? settings.key_last4 || null : null,
    validatedAt: keyRow && settings ? settings.key_validated_at || null : null,
    model: pickModel(settings && settings.preferred_model),
    models: ALLOWED_MODELS,
  };
}

async function verifyWithOpenAI(apiKey, fetchImpl) {
  let res;
  try {
    res = await fetchImpl('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
  } catch {
    return { ok: false, status: 502, message: 'Could not reach OpenAI to verify the key. Try again.' };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, status: 400, message: 'OpenAI rejected this key. Check it and try again.' };
  }
  if (!res.ok) return { ok: false, status: 502, message: 'Could not verify the key with OpenAI. Try again.' };
  return { ok: true };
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
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!KEY_RE.test(apiKey)) {
          return errorResponse(400, 'That does not look like an OpenAI API key (it should start with "sk-").');
        }
        if (body.model !== undefined && !ALLOWED_MODELS.includes(body.model)) {
          return errorResponse(400, 'Unsupported model');
        }
        if (tooManySaves(user.id)) return errorResponse(429, 'Too many attempts. Wait a few minutes and try again.');

        const check = await verifyWithOpenAI(apiKey, doFetch);
        if (!check.ok) return errorResponse(check.status, check.message);

        const now = new Date().toISOString();
        const { error: keyErr } = await supabase
          .from('user_ai_keys')
          .upsert({ user_id: user.id, ciphertext: encryptKey(apiKey, user.id), updated_at: now }, { onConflict: 'user_id' });
        if (keyErr) return errorResponse(500, 'Could not save your key');

        const settings = { user_id: user.id, key_last4: apiKey.slice(-4), key_validated_at: now, updated_at: now };
        if (body.model) settings.preferred_model = body.model;
        const { error: setErr } = await supabase.from('user_ai_settings').upsert(settings, { onConflict: 'user_id' });
        if (setErr) return errorResponse(500, 'Could not save your key');

        return ok(await readStatus(supabase, user.id));
      }

      if (action === 'remove') {
        const { error: delErr } = await supabase.from('user_ai_keys').delete().eq('user_id', user.id);
        if (delErr) return errorResponse(500, 'Could not remove your key');
        await supabase
          .from('user_ai_settings')
          .update({ key_last4: null, key_validated_at: null, updated_at: new Date().toISOString() })
          .eq('user_id', user.id);
        return ok(await readStatus(supabase, user.id));
      }

      if (action === 'set_model') {
        if (!ALLOWED_MODELS.includes(body.model)) return errorResponse(400, 'Unsupported model');
        const { error } = await supabase
          .from('user_ai_settings')
          .upsert({ user_id: user.id, preferred_model: body.model, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
        if (error) return errorResponse(500, 'Could not save your model choice');
        return ok(await readStatus(supabase, user.id));
      }

      return errorResponse(400, "action must be 'status', 'save', 'remove' or 'set_model'");
    } catch {
      // Deliberately no err.message: it could carry request context.
      return errorResponse(500, 'AI key request failed');
    }
  };
}

exports.createHandler = createHandler;
exports._resetRateLimit = () => saves.clear();
exports.handler = withAuth(createHandler());
