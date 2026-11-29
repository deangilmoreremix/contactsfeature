/**
 * Netlify Function: semantic contact search with pgvector.
 * POST { query, limit?: 20 } -> { results: [{ contact, score }], embedded: n, pending: n }
 *
 * The search path only QUERIES the index: it embeds the query and ranks with `match_contacts`. Indexing happens in the
 * background (`ai-index-scheduled` starts OpenAI Batch embedding jobs, `ai-batch-poll` stores the vectors), so a search
 * never scans the owner's contacts. `pending` is how many contacts are not indexed yet (or edited since), from the
 * `unindexed_contact_count()` RPC. Cold start: when NOTHING is indexed yet, the newest INLINE_BOOTSTRAP contacts are
 * embedded inline so a brand-new user gets results immediately instead of waiting for the first batch.
 */
const crypto = require('crypto');
const { supabase } = require('./_supabaseClient');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const responses = require('./_responses');

const INLINE_BOOTSTRAP = 64;

/** Text used to embed a contact (tolerates both name/firstname schemas). */
function contactContent(c) {
  const name = c.name || `${c.firstname || c.firstName || ''} ${c.lastname || c.lastName || ''}`.trim();
  const tags = Array.isArray(c.tags) ? c.tags.join(', ') : c.tags;
  return [name, c.title || c.job_title, c.company, c.industry, c.email, tags, c.notes, c.status]
    .filter((v) => v && String(v).trim())
    .map((v) => String(v).trim())
    .join('\n')
    .slice(0, 6000);
}
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');

exports.contactContent = contactContent;

exports.handler = withAuth(async (event, user) => {
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return errorResponse(400, 'Invalid JSON body'); }
  const query = String(body.query || '').trim();
  if (query.length < 2) return errorResponse(400, 'query is required');
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || 20, 1), 50);

  if (!process.env.OPENAI_API_KEY) return errorResponse(503, 'Semantic search is unavailable: OPENAI_API_KEY is not configured');

  try {
    const { getUserClient } = require('./_supabaseClient');
    // Service client has no auth.uid(); ranking and counting run through the owner-scoped client (RLS).
    const userClient = getUserClient(event.headers.authorization || event.headers.Authorization);

    let embedded = 0;
    const { count: indexedCount, error: cErr } = await supabase.from('contact_embeddings').select('contact_id', { count: 'exact', head: true }).eq('user_id', user.id);
    if (cErr) throw new Error(cErr.message);
    if (!indexedCount) {
      const { data: first, error: fErr } = await supabase.from('contacts').select('*').eq('user_id', user.id).is('deleted_at', null).order('updated_at', { ascending: false }).limit(INLINE_BOOTSTRAP);
      if (fErr) throw new Error(fErr.message);
      const todo = (first || []).map((c) => ({ id: c.id, content: contactContent(c) })).filter((t) => t.content).map((t) => ({ ...t, h: hash(t.content) }));
      if (todo.length) {
        const vectors = await responses.embed(todo.map((t) => t.content));
        const rows = todo.map((t, i) => ({
          contact_id: t.id, user_id: user.id, embedding: JSON.stringify(vectors[i]), content_hash: t.h, updated_at: new Date().toISOString(),
        }));
        const { error: uErr } = await supabase.from('contact_embeddings').upsert(rows, { onConflict: 'contact_id' });
        if (uErr) throw new Error(uErr.message);
        embedded = todo.length;
      }
    }

    const [qVec] = await responses.embed([query]);
    const { data: matches, error: mErr } = await userClient.rpc('match_contacts', {
      query_embedding: JSON.stringify(qVec), match_count: limit,
    });
    if (mErr) throw new Error(mErr.message);

    // Load the matched contacts by id (owner-scoped).
    const matchIds = (matches || []).map((m) => m.contact_id);
    const byId = new Map();
    if (matchIds.length) {
      const { data: matched, error: mcErr } = await supabase.from('contacts').select('*').eq('user_id', user.id).is('deleted_at', null).in('id', matchIds);
      if (mcErr) throw new Error(mcErr.message);
      for (const c of matched || []) byId.set(c.id, c);
    }
    const results = (matches || [])
      .filter((m) => byId.has(m.contact_id))
      .map((m) => ({ contact: byId.get(m.contact_id), score: m.similarity }));

    // Not-yet-indexed contacts (background indexing catches up); a failed count must not fail the search.
    const { data: pendingCount } = await userClient.rpc('unindexed_contact_count');
    const pending = Math.max(Number(pendingCount) || 0, 0);

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({ results, embedded, pending }),
    };
  } catch (e) {
    return errorResponse(500, `Semantic search failed: ${e.message}`);
  }
});
