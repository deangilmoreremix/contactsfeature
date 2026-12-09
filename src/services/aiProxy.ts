import { authedFetch } from '../utils/authedFetch';

export type AiProxyApi = 'responses' | 'chat';

/**
 * Call OpenAI through the authenticated `ai-proxy` Netlify function.
 * Returns the raw Response (status and JSON body are passed through from OpenAI),
 * so existing callers can keep using `response.ok` / `response.json()`.
 * The OpenAI key never reaches the browser.
 */
export function aiProxyFetch(api: AiProxyApi, payload: Record<string, unknown>): Promise<Response> {
  return authedFetch('/.netlify/functions/ai-proxy', {
    method: 'POST',
    body: JSON.stringify({ api, payload }),
  });
}
