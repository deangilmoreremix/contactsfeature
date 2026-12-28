const { supabase } = require('./_supabaseClient');
const { getOpenAI } = require('./_aiClients');
const { authenticateRequest } = require('./_auth');
const { getUserAi, enterAi, AiKeyRequiredError } = require('./_userKey');

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

async function getOrCreateThread(leadId) {
  const { data: existingThread } = await supabase
    .from('agent_threads')
    .select('thread_id')
    .eq('lead_id', leadId)
    .eq('agent_type', 'sdr_autopilot')
    .maybeSingle();

  if (existingThread) {
    return existingThread.thread_id;
  }

  const thread = await getOpenAI().beta.threads.create();

  const { error: insertError } = await supabase
    .from('agent_threads')
    .insert({
      lead_id: leadId,
      thread_id: thread.id,
      agent_type: 'sdr_autopilot',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });

  if (insertError) {
    throw new Error(`Failed to store thread reference: ${insertError.message}`);
  }

  return thread.id;
}

async function cleanupOldThreads(daysOld, userId) {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysOld);

  const { data: ownContacts, error: ownError } = await supabase
    .from('cf_contacts')
    .select('id')
    .eq('user_id', userId);
  if (ownError) throw new Error('Failed to load contacts');
  const ownIds = (ownContacts || []).map((c) => c.id);
  if (ownIds.length === 0) return 0;

  const { data: oldThreads, error: fetchError } = await supabase
    .from('agent_threads')
    .select('thread_id')
    .eq('agent_type', 'sdr_autopilot')
    .in('lead_id', ownIds)
    .lt('updated_at', cutoffDate.toISOString());

  if (fetchError) {
    throw new Error(`Failed to fetch old threads: ${fetchError.message}`);
  }

  if (!oldThreads || oldThreads.length === 0) {
    return 0;
  }

  for (const thread of oldThreads) {
    try {
      await getOpenAI().beta.threads.del(thread.thread_id);
    } catch (_deleteErr) {
      // threads may auto-expire
    }
  }

  const { error: deleteError } = await supabase
    .from('agent_threads')
    .delete()
    .eq('agent_type', 'sdr_autopilot')
    .in('lead_id', ownIds)
    .lt('updated_at', cutoffDate.toISOString());

  if (deleteError) {
    throw new Error(`Failed to delete old threads: ${deleteError.message}`);
  }

  return oldThreads.length;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: corsHeaders, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  const { user, error: authError } = await authenticateRequest(event);
  if (authError) return authError;

  // BYOK: thread calls use the caller's own OpenAI key.
  try {
    enterAi(await getUserAi(user.id));
  } catch (err) {
    if (err instanceof AiKeyRequiredError) {
      return { statusCode: 428, headers: corsHeaders, body: JSON.stringify({ error: err.publicMessage, code: err.code }) };
    }
    return { statusCode: 500, headers: corsHeaders, body: JSON.stringify({ error: 'Could not load AI settings' }) };
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const { action, leadId, daysOld } = body;

    if (action === 'getOrCreate') {
      if (!leadId) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'leadId is required' }) };
      }
      const { data: ownedContact } = await supabase
        .from('cf_contacts')
        .select('id')
        .eq('id', leadId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!ownedContact) {
        return { statusCode: 404, headers: corsHeaders, body: JSON.stringify({ error: 'Contact not found' }) };
      }
      const threadId = await getOrCreateThread(leadId);
      return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ threadId }) };
    }

    if (action === 'cleanup') {
      const count = await cleanupOldThreads(Number(daysOld) > 0 ? Number(daysOld) : 90, user.id);
      return { statusCode: 200, headers: corsHeaders, body: JSON.stringify({ cleaned: count }) };
    }

    return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ error: 'Invalid action. Use "getOrCreate" or "cleanup".' }) };
  } catch (err) {
    console.error('[manage-sdr-thread] error:', err);
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Thread management failed' })
    };
  }
};
