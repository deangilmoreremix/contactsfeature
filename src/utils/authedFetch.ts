/**
 * Authenticated calls to Netlify functions / Supabase edge functions for AI panels.
 * Netlify functions are wrapped by `withAuth` and require the user's Supabase access token.
 * Every failure throws an Error with the real backend message so panels can render it.
 */
import { supabase } from '../lib/supabase';
import { isDemoContact as sharedIsDemoContact } from '../demo/demoFixtures';

export type ApiKeyErrorCode = 'NO_API_KEY' | 'INVALID_API_KEY' | 'PROVIDER_QUOTA';

export class ApiCallError extends Error {
  constructor(message: string, public status: number, public code?: string, public provider?: string) {
    super(message);
    this.name = 'ApiCallError';
  }
}

const API_KEY_CODES: readonly string[] = ['NO_API_KEY', 'INVALID_API_KEY', 'PROVIDER_QUOTA'];

/** True when an error (ApiCallError / AIRequestError / anything with a `code`) means the user's own provider key is missing, invalid or out of quota. */
export function isApiKeyError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && API_KEY_CODES.includes(code);
}

/** Extracts {code, provider} from a 402 body, if it is one of the BYOK codes. */
export function apiKeyErrorFields(status: number, body: any): { code?: string; provider?: string } {
  if (status !== 402 || !body || typeof body !== 'object') return {};
  return API_KEY_CODES.includes(body.code) ? { code: body.code, provider: body.provider } : {};
}

export async function getAccessToken(): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new ApiCallError('Please sign in to use AI features.', 401);
  }
  return session.access_token;
}

/** The signed-in user's id. Throws when nobody is signed in (never falls back to a fake id). */
export async function requireCurrentUserId(): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession();
  const id = session?.user?.id;
  if (!id) throw new ApiCallError('Please sign in to continue.', 401);
  return id;
}

export async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...extra };
}

/** True for demo/mock contacts, which have no backend record (shared demo layer). */
export function isDemoContact(contact?: any): boolean {
  try {
    return sharedIsDemoContact(contact);
  } catch {
    return false;
  }
}

export function errorMessage(err: unknown, fallback = 'Something went wrong'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}

/** Parses a fetch Response into JSON or throws an ApiCallError with the backend's message. */
export async function parseApiResponse<T>(res: Response): Promise<T> {
  const isJson = res.headers.get('content-type')?.includes('application/json');
  let data: any = null;
  let text = '';
  if (isJson) {
    data = await res.json().catch(() => null);
  } else {
    text = await res.text().catch(() => '');
  }
  if (!res.ok) {
    let msg = data?.error || data?.message;
    if (!msg && text && !text.trim().startsWith('<')) msg = text.slice(0, 300);
    if (!msg) msg = res.status === 404
      ? 'This AI service is not available. Run the app with `netlify dev` so serverless functions are served.'
      : `Request failed (${res.status})`;
    if (res.status === 401) msg = 'Your session has expired. Please sign in again.';
    const f = apiKeyErrorFields(res.status, data);
    throw new ApiCallError(typeof msg === 'string' ? msg : JSON.stringify(msg), res.status, f.code, f.provider);
  }
  if (data === null) {
    throw new ApiCallError(
      'The AI service returned an unexpected response. Run the app with `netlify dev` so serverless functions are served.',
      res.status || 502
    );
  }
  return data as T;
}

/** POST (default) / GET JSON to /.netlify/functions/<name> with the user's access token. */
export async function callNetlify<T = any>(
  name: string,
  body?: Record<string, unknown>,
  opts: { method?: 'GET' | 'POST'; signal?: AbortSignal; query?: Record<string, string> } = {}
): Promise<T> {
  const headers = await authHeaders();
  const method = opts.method ?? 'POST';
  const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : '';
  let res: Response;
  try {
    const init: RequestInit = { method, headers };
    if (method === 'POST') init.body = JSON.stringify(body ?? {});
    if (opts.signal) init.signal = opts.signal;
    res = await fetch(`/.netlify/functions/${name}${qs}`, init);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new ApiCallError('Could not reach the AI service. Check your connection and try again.', 0);
  }
  return parseNetlifyResponse<T>(name, res);
}

/** A missing Netlify function answers 404 (or the SPA's HTML fallback) instead of JSON. */
export async function parseNetlifyResponse<T>(name: string, res: Response): Promise<T> {
  const isJson = res.headers.get('content-type')?.includes('application/json');
  if (!isJson && (res.status === 404 || res.ok)) {
    throw new ApiCallError(
      `Backend not deployed: the "${name}" serverless function is not available (/.netlify/functions/${name}). This feature cannot run until that function is deployed.`,
      404
    );
  }
  return parseApiResponse<T>(res);
}

/** Invoke a Supabase edge function (session token attached by supabase-js) and surface real errors. */
export async function invokeEdge<T = any>(name: string, body: Record<string, unknown>): Promise<T> {
  await getAccessToken();
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    const ctx = (error as any).context;
    if (ctx && typeof ctx.json === 'function') {
      const parsed = await ctx.json().catch(() => null);
      msg = parsed?.error || parsed?.message || msg;
      const status = (ctx as any)?.status ?? 500;
      const f = apiKeyErrorFields(status, parsed);
      throw new ApiCallError(msg || `${name} failed`, status, f.code, f.provider);
    }
    throw new ApiCallError(msg || `${name} failed`, (ctx as any)?.status ?? 500);
  }
  if (data && typeof data === 'object' && (data as any).success === false) {
    throw new ApiCallError((data as any).error || `${name} failed`, 500);
  }
  return data as T;
}

/** POST raw fetch to a Supabase edge function with the user's access token (not the anon key). */
export async function fetchEdge<T = any>(name: string, body: unknown, init: { method?: string; query?: Record<string, string> } = {}): Promise<T> {
  const base = import.meta.env['VITE_SUPABASE_URL'];
  if (!base) throw new ApiCallError('Supabase is not configured.', 500);
  const headers = await authHeaders({ apikey: import.meta.env['VITE_SUPABASE_ANON_KEY'] || '' });
  const qs = init.query ? `?${new URLSearchParams(init.query).toString()}` : '';
  const method = init.method ?? 'POST';
  const reqInit: RequestInit = { method, headers };
  if (method !== 'GET') reqInit.body = JSON.stringify(body ?? {});
  const res = await fetch(`${base}/functions/v1/${name}${qs}`, reqInit);
  return parseApiResponse<T>(res);
}
