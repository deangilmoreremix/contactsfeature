import { supabase } from '../lib/supabase';
import { AiKeyRequiredError, notifyAiKeyRequired } from './aiKeyRequired';
import { EmailKeyRequiredError, notifyEmailKeyRequired } from './emailKeyRequired';

/**
 * fetch() wrapper for our authenticated Netlify functions.
 * Attaches the current Supabase session token as a Bearer token and throws a
 * clear error when the user is not signed in (instead of a confusing 401).
 *
 * BYOK: a 428 { code: 'ai_key_required' } reply means the user has no usable OpenAI key, so this
 * throws AiKeyRequiredError (and notifies the UI) rather than returning a failed Response.
 * The same goes for { code: 'email_key_required' } (email not connected) and 'email_key_rejected'
 * (the email provider refused the saved key): both throw EmailKeyRequiredError.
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

  if (response.status === 428 || response.status === 502) {
    const body = await response.clone().json().catch(() => null) as { code?: string; error?: string } | null;
    if (response.status === 428 && body?.code === 'ai_key_required') {
      notifyAiKeyRequired();
      throw new AiKeyRequiredError(body.error || undefined);
    }
    if (body?.code === 'email_key_required' || body?.code === 'email_key_rejected') {
      notifyEmailKeyRequired();
      throw new EmailKeyRequiredError(body.error || undefined);
    }
  }
  return response;
}
