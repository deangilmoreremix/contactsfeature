import React, { useEffect } from 'react';
import { KeyRound, X } from 'lucide-react';
import { ApiKeysPanel } from './ApiKeysPanel';
import { useApiKeyPromptStore } from '../../store/apiKeyPromptStore';

/** Global host: opens whenever any banner/button calls `useApiKeyPromptStore.getState().openPanel()`. */
export const ApiKeysModalHost: React.FC = () => {
  const open = useApiKeyPromptStore((s) => s.open);
  const close = useApiKeyPromptStore((s) => s.closePanel);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-label="API keys" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white shadow-2xl dark:bg-gray-900">
        <div className="flex items-center justify-between border-b border-gray-200 p-4 dark:border-gray-700">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
            <KeyRound className="h-5 w-5 text-blue-600" aria-hidden="true" /> API keys
          </h3>
          <button type="button" onClick={close} aria-label="Close" className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="p-4">
          <ApiKeysPanel />
        </div>
      </div>
    </div>
  );
};

export default ApiKeysModalHost;
