import { supabase } from '../lib/supabase';

/**
 * fetch() wrapper for our authenticated Netlify functions.
 * Attaches the current Supabase session token as a Bearer token and throws a
 * clear error when the user is not signed in (instead of a confusing 401).
 */
export async function authedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Not authenticated. Please sign in and try again.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${session.access_token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
