/**
 * Ownership helpers for server-side OpenAI conversations (`conv_...`) stored in agent_threads.
 * A conversation id is only usable by the user who owns the lead (contact) the thread belongs to.
 */
const { supabase } = require('./_supabaseClient');

const CONVERSATION_ID_RE = /^conv_[A-Za-z0-9_-]{4,200}$/;

/**
 * Metadata OpenAI holds for a conversation. It is stamped by our server when the conversation is created
 * (manage-sdr-thread: { user_id, lead_id, agent_type }) and cannot be written by clients, unlike agent_threads.thread_id,
 * which a signed-in user can set to any value their RLS policy allows. Unknown/unretrievable conversations return null.
 */
const LOOKUP_TIMEOUT_MS = 5000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const metaCache = new Map(); // conversationId -> { meta, at }  (only successful lookups; the stamped metadata never changes)

async function conversationMetadata(conversationId, deps = {}) {
  const hit = metaCache.get(conversationId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS && !deps.retrieveConversation) return hit.meta;
  try {
    // Short per-call timeout and no retries: a slow OpenAI must degrade to "not owned" quickly, not hold the request
    // for the shared client's long default.
    const retrieve = deps.retrieveConversation
      || ((id) => require('./_responses').getClient().conversations.retrieve(id, { timeout: LOOKUP_TIMEOUT_MS, maxRetries: 0 }));
    const conv = await retrieve(conversationId);
    const meta = (conv && conv.metadata) || null;
    if (meta && !deps.retrieveConversation) {
      if (metaCache.size >= CACHE_MAX) metaCache.delete(metaCache.keys().next().value);
      metaCache.set(conversationId, { meta, at: Date.now() });
    }
    return meta;
  } catch (_) {
    return null;
  }
}

/**
 * True when `conversationId` is an agent_threads row whose lead belongs to `userId` AND the conversation itself was
 * stamped with that user's id by the server. The row alone is not proof: a user could point their own lead's thread
 * at someone else's conversation id.
 */
async function userOwnsConversation(userId, conversationId, db = supabase, deps = {}) {
  if (!userId || typeof conversationId !== 'string' || !CONVERSATION_ID_RE.test(conversationId)) return false;
  const { data: thread, error } = await db
    .from('agent_threads').select('lead_id').eq('thread_id', conversationId).maybeSingle();
  if (error || !thread || !thread.lead_id) return false;
  const { data: contact, error: cErr } = await db
    .from('contacts').select('id').eq('id', thread.lead_id).eq('user_id', userId).maybeSingle();
  if (cErr || !contact) return false;
  const meta = await conversationMetadata(conversationId, deps);
  return !!meta && meta.user_id === userId;
}

/**
 * True when `conversationId` is the thread of this specific lead (caller must already own the lead) AND the conversation
 * was server-stamped with the caller's user id. The stamped `lead_id` is deliberately NOT compared: merging contacts
 * re-points the thread row to the surviving lead while the conversation keeps the merged-away lead's id, and the user id
 * is what proves the conversation is the caller's (a forged thread row cannot change it).
 */
async function conversationBelongsToLead(leadId, conversationId, db = supabase, deps = {}, userId) {
  if (!userId || typeof conversationId !== 'string' || !CONVERSATION_ID_RE.test(conversationId)) return false;
  const { data, error } = await db
    .from('agent_threads').select('id').eq('thread_id', conversationId).eq('lead_id', leadId).maybeSingle();
  if (error || !data) return false;
  const meta = await conversationMetadata(conversationId, deps);
  return !!meta && meta.user_id === userId;
}

module.exports = { conversationBelongsToLead, userOwnsConversation, conversationMetadata, CONVERSATION_ID_RE, _metaCache: metaCache };
