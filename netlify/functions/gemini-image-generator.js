const { supabase } = require('./_supabaseClient');
const { failure, serverError } = require('./_errors');
const { CORS_HEADERS, errorResponse } = require('./_auth');
const { withAuthQuota } = require('./_quota');
const { createRawResponse } = require('./_responses');
const { UUID_RE, parseJsonBody } = require('./_agentCatalog');
const { isDemoRequest } = require('./_demo');

/**
 * Image generation for src/services/imageAgentService.ts.
 *
 * The URL keeps its historical name, but this function does NOT call Gemini. The Supabase edge function of the same
 * name is a placeholder that returns via.placeholder.com URLs (fabricated output, no auth), so proxying it would hand
 * fake images to the UI. Per the project rule that all AI goes through the OpenAI Responses API, images are generated
 * with the Responses `image_generation` tool, stored in the `generated-images` bucket and recorded in `generated_images`.
 *
 * POST {prompt, variants?: 1-4, seeds?: up to 3 image data URLs, aspect_ratio?, contact_id?, deal_id?, agent_id?, feature?, format?, demo?}
 *   -> {success, images:[{id, filename, url, thumbnail_url, metadata}], metadata:{total_generated, model}}
 */
const BUCKET = 'generated-images';
const HARD_MAX_VARIANTS = 4;
const MAX_PROMPT = 4000;
const SIGNED_URL_TTL_SECONDS = 3600;
const LABEL_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** Max images per request: IMAGE_MAX_VARIANTS (default 2), never more than the hard cap of 4. Requests above it are clamped. */
function maxVariants() {
  const n = Number.parseInt(process.env.IMAGE_MAX_VARIANTS || '', 10);
  return Math.min(HARD_MAX_VARIANTS, Number.isFinite(n) && n >= 1 ? n : 2);
}

/** Every generated image costs one quota unit. */
function quotaCost(body) {
  const n = Number(body && body.variants);
  const wanted = Number.isInteger(n) && n >= 1 ? n : 1;
  return Math.min(wanted, maxVariants());
}
const SIZES = {
  '1:1': '1024x1024',
  '16:9': '1536x1024', '3:2': '1536x1024', '4:3': '1536x1024',
  '9:16': '1024x1536', '2:3': '1024x1536', '3:4': '1024x1536',
};

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

const MAX_SEEDS = 3;
const MAX_SEED_CHARS = 2_000_000; // ~1.5 MB of image per reference

/** Validate optional reference images: image data URLs only, bounded count and size. */
function parseSeeds(seeds) {
  if (seeds === undefined || seeds === null) return [];
  if (!Array.isArray(seeds)) throw Object.assign(new Error('seeds must be an array of image data URLs'), { statusCode: 400 });
  if (seeds.length > MAX_SEEDS) throw Object.assign(new Error(`At most ${MAX_SEEDS} reference images are allowed`), { statusCode: 400 });
  for (const seed of seeds) {
    if (typeof seed !== 'string' || !/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(seed) || seed.length > MAX_SEED_CHARS) {
      throw Object.assign(new Error('Each reference image must be a PNG, JPEG or WebP data URL under about 1.5 MB'), { statusCode: 400 });
    }
  }
  return seeds;
}

async function generateOne(prompt, size, seeds = [], userId) {
  const input = seeds.length
    ? [{ role: 'user', content: [{ type: 'input_text', text: prompt }, ...seeds.map((url) => ({ type: 'input_image', image_url: url }))] }]
    : prompt;
  const response = await createRawResponse({
    userId,
    tier: 'fast',
    input,
    tools: [{ type: 'image_generation', size, output_format: 'png' }],
    toolChoice: { type: 'image_generation' },
  });
  if (response.status === 'incomplete') throw Object.assign(new Error('Image generation did not finish'), { statusCode: 502 });
  const call = (response.output || []).find((o) => o.type === 'image_generation_call' && typeof o.result === 'string' && o.result);
  if (!call) throw Object.assign(new Error('The model did not return an image (the prompt may have been declined)'), { statusCode: 502 });
  return { base64: call.result, model: response.model };
}

exports.handler = withAuthQuota(async (event, user) => {
  const body = parseJsonBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  if (typeof body.prompt !== 'string' || !body.prompt.trim()) return errorResponse(400, 'prompt is required');
  if (body.prompt.length > MAX_PROMPT) return errorResponse(400, `prompt must be at most ${MAX_PROMPT} characters`);
  const requested = body.variants === undefined ? 1 : Number(body.variants);
  if (!Number.isInteger(requested) || requested < 1 || requested > HARD_MAX_VARIANTS) return errorResponse(400, `variants must be between 1 and ${HARD_MAX_VARIANTS}`);
  const variants = Math.min(requested, maxVariants());
  let seeds;
  try { seeds = parseSeeds(body.seeds); } catch (e) { return errorResponse(e.statusCode || 400, e.message); }
  const aspect = body.aspect_ratio || '1:1';
  const size = SIZES[aspect];
  if (!size) return errorResponse(400, `aspect_ratio must be one of ${Object.keys(SIZES).join(', ')}`);
  for (const key of ['agent_id', 'feature', 'format']) {
    if (body[key] != null && (typeof body[key] !== 'string' || !LABEL_RE.test(body[key]))) return errorResponse(400, `${key} must be 1-64 letters, digits, "-" or "_"`);
  }
  for (const key of ['contact_id', 'deal_id']) {
    if (body[key] != null && (typeof body[key] !== 'string' || !UUID_RE.test(body[key]))) return errorResponse(400, `${key} must be a valid UUID`);
  }

  if (isDemoRequest(body)) {
    return ok({ success: true, demo: true, images: [], metadata: { total_generated: 0, model: 'demo' }, message: 'Demo mode: no image was generated.' });
  }

  try {
    // Linking an image to a contact/deal requires owning it.
    if (body.contact_id) {
      const { data, error } = await supabase.from('contacts').select('id').eq('id', body.contact_id).eq('user_id', user.id).maybeSingle();
      if (error) return serverError('gemini-image-generator', error, { message: 'Failed to verify contact' });
      if (!data) return errorResponse(404, 'Contact not found');
    }
    if (body.deal_id) {
      const { data, error } = await supabase.from('deals').select('id').eq('id', body.deal_id).eq('user_id', user.id).maybeSingle();
      if (error) return serverError('gemini-image-generator', error, { message: 'Failed to verify deal' });
      if (!data) return errorResponse(404, 'Deal not found');
    }

    const generated = await Promise.all(Array.from({ length: variants }, () => generateOne(body.prompt.trim(), size, seeds, user.id)));

    const images = [];
    const stamp = Date.now();
    for (let i = 0; i < generated.length; i++) {
      const buffer = Buffer.from(generated[i].base64, 'base64');
      const filename = `${user.id}/${stamp}_${i + 1}.png`;
      const { error: uploadError } = await supabase.storage.from(BUCKET).upload(filename, buffer, { contentType: 'image/png', upsert: false });
      if (uploadError) throw new Error(`Image upload failed: ${uploadError.message}`);
      const metadata = {
        prompt: body.prompt.trim(), aspect_ratio: aspect, size, model: generated[i].model || null, variant: i + 1,
        contact_id: body.contact_id || null, deal_id: body.deal_id || null,
        agent_id: body.agent_id || null, feature: body.feature || null, format: body.format || null,
        generation_timestamp: new Date().toISOString(),
      };
      const { data: row, error: dbError } = await supabase.from('generated_images').insert({
        // The bucket is private: the storage PATH is stored (in filename and url); clients get 1-hour signed URLs.
        user_id: user.id, filename, original_filename: `image_${stamp}_${i + 1}.png`, url: filename,
        thumbnail_url: null, file_size: buffer.length, mime_type: 'image/png', metadata,
      }).select('id, filename, url, thumbnail_url, metadata').maybeSingle();
      if (dbError || !row) {
        await supabase.storage.from(BUCKET).remove([filename]).catch(() => {});
        throw new Error(`Failed to record image: ${dbError ? dbError.message : 'no row returned'}`);
      }
      const { data: signed, error: signError } = await supabase.storage.from(BUCKET).createSignedUrl(filename, SIGNED_URL_TTL_SECONDS);
      if (signError || !signed) throw new Error(`Failed to sign image URL: ${signError ? signError.message : 'no url'}`);
      images.push({ ...row, storage_path: filename, url: signed.signedUrl, expires_in: SIGNED_URL_TTL_SECONDS });
    }

    return ok({ success: true, images, metadata: { total_generated: images.length, requested_variants: requested, model: generated[0].model || null, cost_estimate: null } });
  } catch (err) {
    return failure('gemini-image-generator', err, 'Image generation failed');
  }
}, { cost: quotaCost });
