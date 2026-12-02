import React, { useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import { useApiKeyStatus } from '../../hooks/useApiKeyStatus';
import { useApiKeyPromptStore } from '../../store/apiKeyPromptStore';

/** Dismissible, non-blocking nudge shown to signed-in users who have not added an OpenAI key. Demo contacts work without it. */
export const ApiKeyFirstRunBanner: React.FC = () => {
  const { signedIn, loaded, hasOpenAI } = useApiKeyStatus();
  const openPanel = useApiKeyPromptStore((s) => s.openPanel);
  const [dismissed, setDismissed] = useState(false);

  if (!signedIn || !loaded || hasOpenAI || dismissed) return null;
  return (
    <div
      data-testid="api-key-first-run"
      className="mx-4 mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-700 dark:bg-blue-900/20 dark:text-blue-200"
    >
      <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-[12rem] flex-1">Add your OpenAI key to enable AI features. Demo contacts keep working without one.</span>
      <button
        type="button"
        onClick={() => openPanel('openai')}
        className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
      >
        Add API key
      </button>
      <button type="button" onClick={() => setDismissed(true)} aria-label="Dismiss" className="rounded p-1 hover:bg-blue-100 dark:hover:bg-blue-800/40">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};

export default ApiKeyFirstRunBanner;
