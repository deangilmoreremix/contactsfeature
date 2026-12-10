/**
 * Supabase query builders are thenables, not promises: they have no .catch().
 * Calling builder.insert(...).catch(...) throws a TypeError, which previously
 * pushed already-completed work (e.g. a sent email) into the error path.
 */

/** Insert a row for logging purposes. Never throws; failures are only logged. */
async function insertBestEffort(client, table, row) {
  try {
    const { error } = await client.from(table).insert(row);
    if (error) console.warn(`best-effort insert into ${table} failed`, error.code || '', error.message);
    return !error;
  } catch (err) {
    console.warn(`best-effort insert into ${table} threw`, err && err.message);
    return false;
  }
}

module.exports = { insertBestEffort };
