import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { listApiKeys, type ApiKeyStatus } from '../services/apiKeysService';
import { useApiKeyPromptStore } from '../store/apiKeyPromptStore';
import { errorMessage } from '../utils/authedFetch';

/**
 * Whether the signed-in user has saved their own provider keys (hints only, never the key).
 * Does nothing (no network call) when nobody is signed in, so demo/signed-out flows never hit api-keys.
 */
export function useApiKeyStatus() {
  const version = useApiKeyPromptStore((s) => s.version);
  const [keys, setKeys] = useState<ApiKeyStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await supabase.auth.getSession();
      if (!data?.session?.access_token) {
        setSignedIn(false);
        setKeys([]);
        return;
      }
      setSignedIn(true);
      setKeys(await listApiKeys());
      setLoaded(true);
    } catch (e) {
      setError(errorMessage(e, 'Could not load your API keys.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, version]);

  return {
    keys,
    loading,
    error,
    signedIn,
    loaded,
    hasOpenAI: keys.some((k) => k.provider === 'openai'),
    hasElevenLabs: keys.some((k) => k.provider === 'elevenlabs'),
    refresh,
  };
}
