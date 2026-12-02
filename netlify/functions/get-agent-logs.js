const { supabase } = require('./_supabaseClient');
const { serverError, failure } = require('./_errors');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { UUID_RE, parseJsonBody } = require('./_agentCatalog');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * POST {contactId?, limit?} -> {logs:[{message, level, agentType, contactId, createdAt, source}]}
 * Merges the caller's agent_logs and agent_runs (newest first). Every query is filtered by user_id.
 */
exports.handler = withAuth(async (event, user) => {
  const body = parseJsonBody(event);
  if (!body) return errorResponse(400, 'Invalid JSON body');

  const contactId = body.contactId ? String(body.contactId) : null;
  if (contactId && !UUID_RE.test(contactId)) return errorResponse(400, 'contactId must be a valid contact UUID');
  const requested = body.limit === undefined ? DEFAULT_LIMIT : Number(body.limit);
  if (!Number.isInteger(requested) || requested < 1) return errorResponse(400, 'limit must be a positive integer');
  const limit = Math.min(requested, MAX_LIMIT);

  try {
    let logsQuery = supabase
      .from('agent_logs')
      .select('id, contact_id, agent_type, level, message, created_at')
      .eq('user_id', user.id);
    let runsQuery = supabase
      .from('agent_runs')
      .select('id, contact_id, agent_id, status, error_message, execution_time_ms, created_at')
      .eq('user_id', user.id);
    if (contactId) {
      logsQuery = logsQuery.eq('contact_id', contactId);
      runsQuery = runsQuery.eq('contact_id', contactId);
    }
    const [logsRes, runsRes] = await Promise.all([
      logsQuery.order('created_at', { ascending: false }).limit(limit),
      runsQuery.order('created_at', { ascending: false }).limit(limit),
    ]);
    if (logsRes.error) return serverError('get-agent-logs', logsRes.error, { message: 'Failed to load agent logs' });
    if (runsRes.error) return serverError('get-agent-logs', runsRes.error, { message: 'Failed to load agent runs' });

    const logs = [
      ...(logsRes.data || []).map((l) => ({
        id: l.id, source: 'agent_logs', message: l.message, level: l.level || 'info',
        agentType: l.agent_type || null, contactId: l.contact_id || null, createdAt: l.created_at,
      })),
      ...(runsRes.data || []).map((r) => ({
        id: r.id, source: 'agent_runs',
        message: `Run of ${r.agent_id}: ${r.status}${r.error_message ? ` (${r.error_message})` : ''}${r.execution_time_ms != null ? ` in ${r.execution_time_ms} ms` : ''}`,
        level: r.status === 'failed' ? 'error' : 'info',
        agentType: r.agent_id, contactId: r.contact_id || null, createdAt: r.created_at,
      })),
    ]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, limit);

    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify({ logs }) };
  } catch (err) {
    return failure('get-agent-logs', err, 'Failed to load agent logs');
  }
});
