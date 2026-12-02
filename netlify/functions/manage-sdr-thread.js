const { supabase } = require('./_supabaseClient');
const { failure } = require('./_errors');
const { isValidUUID } = require('./_validation');
const { withAuth } = require('./_auth');
const { createConversation, deleteConversation } = require('./_responses');

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

async function getOrCreateThread(leadId, user) {
  const { data: owned } = await supabase
    .from('contacts')
    .select('id')
    .eq('id', leadId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!owned) {
    const err = new Error('Lead not found');
    err.statusCode = 404;
    throw err;
  }

  const { data: existingThread } = await supabase
    .from('agent_threads')
    .select('thread_id')
    .eq('lead_id', leadId)
    .eq('agent_type', 'sdr_autopilot')
    .maybeSingle();

  if (existingThread && String(existingThread.thread_id).startsWith('conv_')) {
    return existingThread.thread_id;
  }
  if (existingThread) {
    // Legacy Assistants thread id (thread_...): replace with a Responses conversation.
    const migrated = await createConversation({ lead_id: String(leadId), agent: 'sdr_autopilot' }, { userId: user.id });
    const { error: updateError } = await supabase
      .from('agent_threads')
      .update({ thread_id: migrated, updated_at: new Date().toISOString() })
      .eq('lead_id', leadId)
      .eq('agent_type', 'sdr_autopilot');
    if (updateError) throw new Error(`Failed to update thread reference: ${updateError.message}`);
    return migrated;
  }

  // OpenAI Conversations (Responses API) replace the deprecated Assistants threads.
  const conversationId = await createConversation({ lead_id: String(leadId), agent: 'sdr_autopilot' }, { userId: user.id });

  const { error: insertError } = await supabase
    .from('agent_threads')
    .insert({
      lead_id: leadId,
      thread_id: conversationId,
      agent_type: 'sdr_autopilot',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });

  if (insertError) {
    throw new Error(`Failed to store thread reference: ${insertError.message}`);
  }

  return conversationId;
}

async function cleanupOldThreads(daysOld, user) {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysOld);

  // Only touch threads for leads owned by the caller.
  const { data: ownedContacts, error: ownedError } = await supabase
    .from('contacts')
    .select('id')
    .eq('user_id', user.id);
  if (ownedError) throw new Error(`Failed to load contacts: ${ownedError.message}`);
  const leadIds = (ownedContacts || []).map((c) => c.id);
  if (leadIds.length === 0) return 0;

  const { data: oldThreads, error: fetchError } = await supabase
    .from('agent_threads')
    .select('thread_id')
    .eq('agent_type', 'sdr_autopilot')
    .in('lead_id', leadIds)
    .lt('updated_at', cutoffDate.toISOString());

  if (fetchError) {
    throw new Error(`Failed to fetch old threads: ${fetchError.message}`);
  }

  if (!oldThreads || oldThreads.length === 0) {
    return 0;
  }

  for (const thread of oldThreads) {
    try {
      if (String(thread.thread_id).startsWith('conv_')) await deleteConversation(thread.thread_id, { userId: user.id });
    } catch (_deleteErr) {
      // conversations may already be expired/deleted
    }
  }

  const { error: deleteError } = await supabase
    .from('agent_threads')
    .delete()
    .eq('agent_type', 'sdr_autopilot')
    .in('lead_id', leadIds)
    .lt('updated_at', cutoffDate.toISOString());

  if (deleteError) {
    throw new Error(`Failed to delete old threads: ${deleteError.message}`);
  }

  return oldThreads.length;
}

exports.handler = withAuth(async (event, user) => {

  try {
    const body = JSON.parse(event.body || '{}');
    const { action, leadId, daysOld } = body;

    if (action === 'getOrCreate') {
      if (!leadId) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'leadId is required' }) };
      }
      if (!isValidUUID(leadId)) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'leadId must be a valid UUID' }) };
      }
      const threadId = await getOrCreateThread(leadId, user);
      return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ threadId }) };
    }

    if (action === 'cleanup') {
      // daysOld: whole number of days, 1..365 (default 90).
      let days = 90;
      if (daysOld !== undefined && daysOld !== null) {
        if (typeof daysOld !== 'number' || !Number.isInteger(daysOld) || daysOld < 1 || daysOld > 365) {
          return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'daysOld must be a whole number between 1 and 365' }) };
        }
        days = daysOld;
      }
      const count = await cleanupOldThreads(days, user);
      return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ cleaned: count }) };
    }

    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Invalid action. Use "getOrCreate" or "cleanup".' }) };
  } catch (err) {
    return failure('manage-sdr-thread', err, 'Thread management failed');
  }
});
