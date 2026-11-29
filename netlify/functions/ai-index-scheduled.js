/**
 * Scheduled (every 30 minutes, netlify.toml): background semantic-search indexing.
 * Finds contacts with no embedding (or edited since it) across users, and starts ONE OpenAI Batch embeddings job per
 * user (50% cheaper, 24h window). `ai-batch-poll` applies the finished vectors (stale-vector rejection included), so a
 * search only ever queries the index. Bounded per run; users with an open embed batch are skipped.
 */
const { scheduledOnly } = require('./_scheduled');
const { supabase } = require('./_supabaseClient');
const { startBatch, MAX_CONTACTS_PER_BATCH } = require('./_batch');
const { createLogger } = require('./_logger');

const log = createLogger('ai-index-scheduled');
const SCAN_ROWS = 2000;
const MAX_USERS_PER_RUN = 20;
const OPEN_STATUS_EXCLUDED = '(failed,expired,cancelled)';

async function runIndexer(db = supabase) {
  if (!process.env.OPENAI_API_KEY) return { skipped: 'OPENAI_API_KEY is not configured', started: 0 };

  const { data: needing, error } = await db.rpc('contacts_needing_embedding', { max_rows: SCAN_ROWS });
  if (error) throw new Error(error.message);

  const byUser = new Map();
  for (const r of needing || []) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id).push(r.id);
  }

  let started = 0;
  for (const [userId, ids] of [...byUser.entries()].slice(0, MAX_USERS_PER_RUN)) {
    try {
      const { data: open } = await db.from('ai_batches').select('id').eq('user_id', userId).eq('kind', 'embed')
        .is('applied_at', null).not('status', 'in', OPEN_STATUS_EXCLUDED).limit(1);
      if (open && open.length) continue;

      const { data: contacts, error: cErr } = await db.from('contacts').select('*').in('id', ids.slice(0, MAX_CONTACTS_PER_BATCH)).eq('user_id', userId).is('deleted_at', null);
      if (cErr) throw new Error(cErr.message);
      if (!contacts || !contacts.length) continue;

      const { row } = await startBatch({ supabase: db, userId, kind: 'embed', contacts });
      if (row) started++;
    } catch (err) {
      log.warn('Index batch failed', { userId, error: err.message });
    }
  }
  return { users: byUser.size, started };
}

exports.runIndexer = runIndexer;
exports.handler = scheduledOnly(async () => {
  try {
    return { statusCode: 200, body: JSON.stringify(await runIndexer()) };
  } catch (err) {
    log.error('Indexer error', { error: err.message });
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
});
