const { supabase } = require('./_supabaseClient');
const { failure } = require('./_errors');
const { withAuth, CORS_HEADERS, errorResponse } = require('./_auth');
const { BUILTIN_AGENTS } = require('./_agentCatalog');

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

/**
 * Agent catalog for the control panel: built-in agents + rows of agent_metadata + enabled outbound_agents.
 * These tables are global catalogs (no per-user rows); the caller must still be authenticated.
 * A catalog table that is missing is reported in `warnings`; any other DB error fails the request.
 */
async function loadCatalog(table, columns) {
  const { data, error } = await supabase.from(table).select(columns).limit(200);
  if (error) {
    if (MISSING_TABLE_CODES.has(error.code)) return { rows: [], warning: `Table ${table} does not exist yet` };
    throw new Error(`Failed to load ${table}: ${error.message}`);
  }
  return { rows: data || [], warning: null };
}

exports.handler = withAuth(async () => {
  try {
    const warnings = [];
    const agents = BUILTIN_AGENTS.map((a) => ({ ...a, source: 'builtin' }));
    const seen = new Set(agents.map((a) => a.id));

    const meta = await loadCatalog('agent_metadata', 'id, name, description');
    if (meta.warning) warnings.push(meta.warning);
    for (const row of meta.rows) {
      if (!row || !row.id || seen.has(row.id) || seen.has(row.name)) continue;
      seen.add(row.id);
      agents.push({ id: String(row.id), name: row.name || String(row.id), description: row.description || '', source: 'agent_metadata' });
    }

    const outbound = await loadCatalog('outbound_agents', '*');
    if (outbound.warning) warnings.push(outbound.warning);
    for (const row of outbound.rows) {
      if (!row || row.enabled === false || row.active === false) continue;
      const id = row.key || row.id;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      agents.push({ id: String(id), name: row.name || String(id), description: row.description || row.persona || '', source: 'outbound_agents' });
    }

    return { statusCode: 200, headers: CORS_HEADERS, body: JSON.stringify({ agents, warnings }) };
  } catch (err) {
    return failure('get-agents', err, 'Failed to load agents');
  }
});
