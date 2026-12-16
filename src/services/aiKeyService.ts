import { authedFetch } from '../utils/authedFetch';
import { notifyAiKeyChanged } from '../utils/aiKeyRequired';

/** What the server tells the browser about the user's saved OpenAI key. The key itself never comes back. */
export type AiKeyStatus = {
  hasKey: boolean;
  last4: string | null;
  validatedAt: string | null;
  model: string;
  models: string[];
};

type Action = 'status' | 'save' | 'remove' | 'set_model';

async function callAiKey(action: Action, extra: Record<string, unknown> = {}): Promise<AiKeyStatus> {
  const res = await authedFetch('/.netlify/functions/ai-key', {
    method: 'POST',
    body: JSON.stringify({ action, ...extra }),
  });
  const data = await res.json().catch(() => ({})) as Partial<AiKeyStatus> & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as AiKeyStatus;
}

export const aiKeyService = {
  getStatus: () => callAiKey('status'),

  async saveKey(apiKey: string, model?: string): Promise<AiKeyStatus> {
    const status = await callAiKey('save', { apiKey: apiKey.trim(), ...(model ? { model } : {}) });
    notifyAiKeyChanged();
    return status;
  },

  async removeKey(): Promise<AiKeyStatus> {
    const status = await callAiKey('remove');
    notifyAiKeyChanged();
    return status;
  },

  setModel: (model: string) => callAiKey('set_model', { model }),
};
