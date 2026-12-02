/**
 * Shared helpers for component tests that exercise `callNetlify` (src/utils/authedFetch.ts) with a mocked `fetch`
 * and a signed-in Supabase session.
 *
 * Usage in a test file:
 *   vi.mock('../lib/supabase', async () => (await import('./netlifyTestUtils')).signedInSupabaseModule());
 */
import { expect, vi } from 'vitest';

export const TEST_TOKEN = 'test-access-token';

export function signedInSupabaseModule(extra: Record<string, unknown> = {}) {
  return {
    supabase: {
      auth: {
        // Plain functions (not vi.fn) so tests calling vi.resetAllMocks() keep the signed-in session.
        getSession: async () => ({ data: { session: { access_token: TEST_TOKEN, user: { id: 'user-1' } } } }),
      },
      functions: { invoke: async () => ({ data: null, error: new Error('invoke not mocked in this test') }) },
      ...extra,
    },
  };
}

/** A successful Netlify function response. */
export const okJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A failed Netlify function response carrying the backend's error message. */
export const errJson = (message: string, status = 500) => okJson({ error: message }, status);

/** Assert the n-th fetch call hit `/.netlify/functions/<fn>` with the user's bearer token and this JSON body. */
export function expectNetlifyCall(fetchMock: ReturnType<typeof vi.fn>, fn: string, body: Record<string, unknown>, nth = 0) {
  const [url, init] = fetchMock.mock.calls[nth] as [string, RequestInit];
  expect(url).toBe(`/.netlify/functions/${fn}`);
  expect(init.method).toBe('POST');
  expect((init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TEST_TOKEN}`);
  expect(JSON.parse(init.body as string)).toEqual(body);
}

export const NETWORK_ERROR_TEXT = 'Could not reach the AI service. Check your connection and try again.';
