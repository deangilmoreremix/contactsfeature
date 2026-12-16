import React, { useCallback, useEffect, useState } from 'react';
import { Key } from 'lucide-react';
import { aiKeyService } from '../../services/aiKeyService';
import { AI_KEY_CHANGED_EVENT, AI_KEY_REQUIRED_EVENT } from '../../utils/aiKeyRequired';

type Props = {
  /** Only check while the surface is visible. */
  active: boolean;
  onOpenSettings: () => void;
};

/**
 * Shown when the signed-in user has no usable OpenAI key (BYOK). It appears after the first status
 * check, and again whenever an AI call is blocked for lack of a key. Buttons stay visible; clicking
 * one just surfaces the same prompt.
 */
export const AiKeyBanner: React.FC<Props> = ({ active, onOpenSettings }) => {
  const [missing, setMissing] = useState(false);

  const check = useCallback(async () => {
    try {
      const status = await aiKeyService.getStatus();
      setMissing(!status.hasKey);
    } catch {
      // Not signed in or offline: other banners explain that. Do not claim a key is missing.
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    void check();
    const onRequired = () => setMissing(true);
    const onChanged = () => void check();
    window.addEventListener(AI_KEY_REQUIRED_EVENT, onRequired);
    window.addEventListener(AI_KEY_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(AI_KEY_REQUIRED_EVENT, onRequired);
      window.removeEventListener(AI_KEY_CHANGED_EVENT, onChanged);
    };
  }, [active, check]);

  if (!missing) return null;

  return (
    <div
      role="alert"
      data-testid="ai-key-banner"
      className="mb-3 px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-sm flex items-center justify-between gap-3 dark:bg-blue-900/20 dark:border-blue-700 dark:text-blue-200"
    >
      <span className="flex items-center gap-2">
        <Key className="w-4 h-4 shrink-0" />
        Add your OpenAI API key to use AI features. They run on your own OpenAI account.
      </span>
      <button type="button" className="underline whitespace-nowrap" onClick={onOpenSettings}>
        Add key in Settings
      </button>
    </div>
  );
};
