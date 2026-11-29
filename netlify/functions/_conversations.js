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
async function conversationMetadata(conversationId, deps = {}) {
  try {
    const retrieve = deps.retrieveConversation || ((id) => require('./_responses').getClient().conversations.retrieve(id));
    const conv = await retrieve(conversationId);
    return (conv && conv.metadata) || null;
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
 * True when `conversationId` is the thread of this specific lead (caller must already own the lead) and the conversation
 * was server-stamped with that lead id.
 */
async function conversationBelongsToLead(leadId, conversationId, db = supabase, deps = {}) {
  if (typeof conversationId !== 'string' || !CONVERSATION_ID_RE.test(conversationId)) return false;
  const { data, error } = await db
    .from('agent_threads').select('id').eq('thread_id', conversationId).eq('lead_id', leadId).maybeSingle();
  if (error || !data) return false;
  const meta = await conversationMetadata(conversationId, deps);
  return !!meta && meta.lead_id === leadId;
}

module.exports = { conversationBelongsToLead, userOwnsConversation, conversationMetadata, CONVERSATION_ID_RE };
