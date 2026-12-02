/**
 * Client for the BYOK key vault (netlify/functions/api-keys). Keys are stored encrypted on the server and
 * are NEVER returned: only a 4-character hint comes back. The raw key only passes through `saveApiKey`.
 */
import { callNetlify } from '../utils/authedFetch';

export type ApiKeyProvider = 'openai' | 'elevenlabs';

export interface ApiKeyStatus {
  provider: ApiKeyProvider;
  hint: string;
  updated_at?: string;
}

export async function listApiKeys(): Promise<ApiKeyStatus[]> {
  const res = await callNetlify<{ keys?: ApiKeyStatus[] }>('api-keys', { action: 'list' });
  return Array.isArray(res?.keys) ? res.keys : [];
}

export async function saveApiKey(provider: ApiKeyProvider, apiKey: string): Promise<{ provider: ApiKeyProvider; hint: string }> {
  const res = await callNetlify<{ saved?: boolean; key?: { provider: ApiKeyProvider; hint: string } }>('api-keys', {
    action: 'save',
    provider,
    apiKey,
  });
  if (!res?.saved || !res.key) throw new Error('The key could not be saved.');
  return res.key;
}

export async function testApiKey(provider: ApiKeyProvider): Promise<{ ok: boolean; message: string }> {
  const res = await callNetlify<{ ok: boolean; message?: string }>('api-keys', { action: 'test', provider });
  return { ok: !!res?.ok, message: res?.message || (res?.ok ? 'Key works.' : 'Key test failed.') };
}

export async function deleteApiKey(provider: ApiKeyProvider): Promise<void> {
  await callNetlify('api-keys', { action: 'delete', provider });
}
