/**
 * Ownership checks for functions that receive an entity object from the browser (`{ id, ... }`).
 * The service client bypasses RLS, so the check must happen in code: the row must exist AND belong to the caller.
 */
const { supabase } = require('./_supabaseClient');
const { badRequest } = require('./_errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Throws a 400/404 (statusCode set) unless `entity.id` is a row of `table` owned by `userId`. */
async function requireOwned(table, entity, userId, label) {
  const id = entity && typeof entity === 'object' ? entity.id : undefined;
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw badRequest(`${label}.id must be a valid UUID`);
  const { data, error } = await supabase.from(table).select('id').eq('id', id).eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (!data) {
    const err = new Error(`${label[0].toUpperCase()}${label.slice(1)} not found`);
    err.statusCode = 404;
    throw err;
  }
}

module.exports = { requireOwned };
