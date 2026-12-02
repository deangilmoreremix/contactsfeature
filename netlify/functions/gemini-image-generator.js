const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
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
 * POST {prompt, variants?: 1-4, aspect_ratio?, contact_id?, deal_id?, agent_id?, feature?, format?, demo?}
 *   -> {success, images:[{id, filename, url, thumbnail_url, metadata}], metadata:{total_generated, model}}
 */
const BUCKET = 'generated-images';
const MAX_VARIANTS = 4;
const MAX_PROMPT = 4000;
const SIZES = {
  '1:1': '1024x1024',
  '16:9': '1536x1024', '3:2': '1536x1024', '4:3': '1536x1024',
  '9:16': '1024x1536', '2:3': '1024x1536', '3:4': '1024x1536',
};

function ok(payload) {
  return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify(payload) };
}

async function generateOne(prompt, size) {
  const response = await createRawResponse({
    tier: 'fast',
    input: prompt,
    tools: [{ type: 'image_generation', size, output_format: 'png' }],
    toolChoice: { type: 'image_generation' },
  });
  if (response.status === 'incomplete') throw Object.assign(new Error('Image generation did not finish'), { statusCode: 502 });
  const call = (response.output || []).find((o) => o.type === 'image_generation_call' && typeof o.result === 'string' && o.result);
  if (!call) throw Object.assign(new Error('The model did not return an image (the prompt may have been declined)'), { statusCode: 502 });
  return { base64: call.result, model: response.model };
}

exports.handler = withAuth(async (event, user) => {
  const body = parseJsonBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  if (typeof body.prompt !== 'string' || !body.prompt.trim()) return errorResponse(400, 'prompt is required');
  if (body.prompt.length > MAX_PROMPT) return errorResponse(400, `prompt must be at most ${MAX_PROMPT} characters`);
  const variants = body.variants === undefined ? 1 : Number(body.variants);
  if (!Number.isInteger(variants) || variants < 1 || variants > MAX_VARIANTS) return errorResponse(400, `variants must be between 1 and ${MAX_VARIANTS}`);
  const aspect = body.aspect_ratio || '1:1';
  const size = SIZES[aspect];
  if (!size) return errorResponse(400, `aspect_ratio must be one of ${Object.keys(SIZES).join(', ')}`);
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
      if (error) return errorResponse(500, `Failed to verify contact: ${error.message}`);
      if (!data) return errorResponse(404, 'Contact not found');
    }
    if (body.deal_id) {
      const { data, error } = await supabase.from('deals').select('id').eq('id', body.deal_id).eq('user_id', user.id).maybeSingle();
      if (error) return errorResponse(500, `Failed to verify deal: ${error.message}`);
      if (!data) return errorResponse(404, 'Deal not found');
    }

    const generated = await Promise.all(Array.from({ length: variants }, () => generateOne(body.prompt.trim(), size)));

    const images = [];
    const stamp = Date.now();
    for (let i = 0; i < generated.length; i++) {
      const buffer = Buffer.from(generated[i].base64, 'base64');
      const filename = `${user.id}/${stamp}_${i + 1}.png`;
      const { error: uploadError } = await supabase.storage.from(BUCKET).upload(filename, buffer, { contentType: 'image/png', upsert: false });
      if (uploadError) throw new Error(`Image upload failed: ${uploadError.message}`);
      const { data: urlData } = supabase.storage.from(BUCKET).getPublicUrl(filename);
      const metadata = {
        prompt: body.prompt.trim(), aspect_ratio: aspect, size, model: generated[i].model || null, variant: i + 1,
        contact_id: body.contact_id || null, deal_id: body.deal_id || null,
        agent_id: body.agent_id || null, feature: body.feature || null, format: body.format || null,
        generation_timestamp: new Date().toISOString(),
      };
      const { data: row, error: dbError } = await supabase.from('generated_images').insert({
        user_id: user.id, filename, original_filename: `image_${stamp}_${i + 1}.png`, url: urlData.publicUrl,
        thumbnail_url: null, file_size: buffer.length, mime_type: 'image/png', metadata,
      }).select('id, filename, url, thumbnail_url, metadata').maybeSingle();
      if (dbError || !row) {
        await supabase.storage.from(BUCKET).remove([filename]).catch(() => {});
        throw new Error(`Failed to record image: ${dbError ? dbError.message : 'no row returned'}`);
      }
      images.push(row);
    }

    return ok({ success: true, images, metadata: { total_generated: images.length, model: generated[0].model || null, cost_estimate: null } });
  } catch (err) {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 && err.statusCode !== 401 ? err.statusCode : 500;
    return errorResponse(status, err.message || 'Image generation failed');
  }
});
