/**
 * openai-image: image generation and editing with the signed-in user's own OpenAI key (BYOK).
 *
 * Body: { prompt, variants?: 1-4, aspect_ratio?: '1:1'|'16:9'|'9:16'|..., seeds?: dataUrl[] (edit mode), ...metadata }
 * Response: { success, images: [{ id, filename, url (data URL), thumbnail_url, metadata }], model }
 *
 * - No seeds: POST /v1/images/generations (gpt-image-1, falling back to dall-e-3 when the account
 *   cannot use gpt-image-1).
 * - Seeds: POST /v1/images/edits (gpt-image-1 only).
 * Nothing is persisted here; the browser saves chosen images through the storage service.
 */
const { withAiAuth } = require('./_auth');
const { currentAi, AiKeyRequiredError } = require('./_userKey');
const { AiError, parseBody, clean, json, errorResponse } = require('./_aiJson');

const MAX_SEEDS = 4;
const MAX_SEED_BYTES = 4 * 1024 * 1024;

/** Map an aspect ratio to the closest size gpt-image-1 supports. */
function sizeFor(aspect) {
  const [w, h] = String(aspect || '1:1').split(':').map(Number);
  if (!w || !h) return '1024x1024';
  const ratio = w / h;
  if (ratio > 1.2) return '1536x1024';
  if (ratio < 0.83) return '1024x1536';
  return '1024x1024';
}

const dalleSize = (size) => (size === '1536x1024' ? '1792x1024' : size === '1024x1536' ? '1024x1792' : '1024x1024');

function parseDataUrl(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new AiError(400, 'Seed images must be PNG, JPEG or WebP data URLs');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_SEED_BYTES) throw new AiError(413, 'A seed image is too large (max 4 MB)');
  return { mime: m[1], bytes };
}

async function readImages(res) {
  const data = await res.json().catch(() => ({}));
  return (data.data || []).filter((d) => d && d.b64_json).map((d) => `data:image/png;base64,${d.b64_json}`);
}

async function callOpenAI(url, apiKey, init) {
  let res;
  try {
    res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${apiKey}`, ...(init.headers || {}) } });
  } catch (err) {
    throw new AiError(502, 'AI provider unreachable', err);
  }
  if (res.status === 401) throw new AiKeyRequiredError('Your OpenAI API key was rejected. Check it in Settings.');
  return res;
}

// Image models differ per OpenAI account (some have gpt-image-1, newer ones gpt-image-2, neither has to
// have dall-e-3), so try them in order and move on only when the model itself is unavailable.
const GENERATE_MODELS = ['gpt-image-2', 'gpt-image-1', 'dall-e-3'];
const EDIT_MODELS = ['gpt-image-2', 'gpt-image-1'];

async function modelUnavailable(res) {
  if (res.ok) return false;
  if (res.status === 403 || res.status === 404) return true;
  if (res.status !== 400) return false;
  const text = await res.clone().text().catch(() => '');
  return /model/i.test(text) && /(does not exist|not found|invalid_value|not available|access)/i.test(text);
}

async function generate({ apiKey, prompt, size }) {
  let res;
  let model;
  for (const candidate of GENERATE_MODELS) {
    model = candidate;
    const body = candidate === 'dall-e-3'
      ? { model: candidate, prompt, size: dalleSize(size), n: 1, response_format: 'b64_json' }
      : { model: candidate, prompt, size, n: 1 };
    res = await callOpenAI('https://api.openai.com/v1/images/generations', apiKey, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!(await modelUnavailable(res))) break;
  }
  if (res.status === 429) throw new AiError(429, 'OpenAI rate limit reached. Try again shortly.');
  if (!res.ok) throw new AiError(502, 'Image generation failed');
  const [url] = await readImages(res);
  if (!url) throw new AiError(502, 'No image was returned. Try adjusting the prompt.');
  return { url, model };
}

async function edit({ apiKey, prompt, size, seeds }) {
  let res;
  let model;
  for (const candidate of EDIT_MODELS) {
    model = candidate;
    const form = new FormData();
    form.append('model', candidate);
    form.append('prompt', prompt);
    form.append('size', size);
    form.append('n', '1');
    seeds.forEach((seed, i) => {
      const { mime, bytes } = parseDataUrl(seed);
      form.append('image[]', new Blob([bytes], { type: mime }), `seed-${i}.${mime.split('/')[1]}`);
    });
    res = await callOpenAI('https://api.openai.com/v1/images/edits', apiKey, { method: 'POST', body: form });
    if (!(await modelUnavailable(res))) break;
  }
  if (res.status === 403) {
    throw new AiError(403, 'Editing images needs a verified OpenAI organization with access to an image model.');
  }
  if (res.status === 429) throw new AiError(429, 'OpenAI rate limit reached. Try again shortly.');
  if (!res.ok) throw new AiError(502, 'Image editing failed');
  const [url] = await readImages(res);
  if (!url) throw new AiError(502, 'No image was returned. Try adjusting the prompt or seeds.');
  return { url, model };
}

const handler = async (event) => {
  try {
    const body = parseBody(event);
    const prompt = clean(body.prompt, 4000);
    if (!prompt) throw new AiError(400, 'prompt is required');

    const seeds = Array.isArray(body.seeds) ? body.seeds.slice(0, MAX_SEEDS) : [];
    const variants = Math.max(1, Math.min(Number(body.variants) || 1, 4));
    const size = sizeFor(body.aspect_ratio);
    const { apiKey } = currentAi();

    const images = [];
    let model = GENERATE_MODELS[0];
    for (let i = 0; i < variants; i++) {
      const out = seeds.length ? await edit({ apiKey, prompt, size, seeds }) : await generate({ apiKey, prompt, size });
      model = out.model;
      const id = `img-${Date.now().toString(36)}-${i}`;
      images.push({
        id,
        filename: `${id}.png`,
        url: out.url,
        thumbnail_url: out.url,
        metadata: {
          prompt,
          model: out.model,
          size,
          feature: clean(body.feature, 80) || undefined,
          format: clean(body.format, 80) || undefined,
          agent_id: clean(body.agent_id, 80) || undefined,
        },
      });
    }
    return json(200, { success: true, images, model });
  } catch (err) {
    return errorResponse(err);
  }
};

exports.handler = withAiAuth(handler);
exports.sizeFor = sizeFor;
