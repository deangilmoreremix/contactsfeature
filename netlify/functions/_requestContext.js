/**
 * Per-request context (AsyncLocalStorage) used to surface provider key problems.
 *
 * Many handlers catch AI errors themselves and answer with their own generic 500. When a call failed because the
 * user's key is missing / rejected / out of quota, withAuth (see _auth.js) uses the error recorded here to replace
 * that generic failure with the proper 402 { code, provider } response, so every AI endpoint reports it the same way.
 * If AsyncLocalStorage is unavailable (some test loaders) everything degrades to a no-op.
 */
let als = null;
try {
  const { AsyncLocalStorage } = require('async_hooks');
  als = new AsyncLocalStorage();
} catch { /* no-op fallback */ }

function runWithRequestContext(fn) {
  if (!als) return fn();
  return als.run({ providerError: null }, fn);
}

function noteProviderError(err) {
  const store = als && als.getStore();
  if (store && !store.providerError) store.providerError = err;
}

function getProviderError() {
  const store = als && als.getStore();
  return (store && store.providerError) || null;
}

module.exports = { runWithRequestContext, noteProviderError, getProviderError };
