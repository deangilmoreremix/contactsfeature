import { supabase } from '../lib/supabase';
import { AiKeyRequiredError, notifyAiKeyRequired } from './aiKeyRequired';

/**
 * fetch() wrapper for our authenticated Netlify functions.
 * Attaches the current Supabase session token as a Bearer token and throws a
 * clear error when the user is not signed in (instead of a confusing 401).
 *
 * BYOK: a 428 { code: 'ai_key_required' } reply means the user has no usable OpenAI key, so this
 * throws AiKeyRequiredError (and notifies the UI) rather than returning a failed Response.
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
  const response = await fetch(input, { ...init, headers });

  if (response.status === 428) {
    const body = await response.clone().json().catch(() => null) as { code?: string; error?: string } | null;
    if (body?.code === 'ai_key_required') {
      notifyAiKeyRequired();
      throw new AiKeyRequiredError(body.error || undefined);
    }
  }
  return response;
}
