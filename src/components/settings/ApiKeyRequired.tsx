import React from 'react';
import { KeyRound } from 'lucide-react';
import { isApiKeyError } from '../../utils/authedFetch';
import { useApiKeyPromptStore } from '../../store/apiKeyPromptStore';

export { isApiKeyError };

const PROVIDER_LABEL: Record<string, string> = { openai: 'OpenAI', elevenlabs: 'ElevenLabs' };

/**
 * Renders a "add your key" banner for NO_API_KEY / INVALID_API_KEY / PROVIDER_QUOTA errors, nothing otherwise.
 * Usage: `{isApiKeyError(err) ? <ApiKeyRequired error={err} /> : <GenericError />}`
 */
export const ApiKeyRequired: React.FC<{ error: unknown; className?: string }> = ({ error, className = '' }) => {
  const openPanel = useApiKeyPromptStore((s) => s.openPanel);
  if (!isApiKeyError(error)) return null;
  const e = error as { code: string; provider?: string };
  const provider = e.provider === 'elevenlabs' ? 'elevenlabs' : 'openai';
  const name = PROVIDER_LABEL[provider];
  const message =
    e.code === 'INVALID_API_KEY'
      ? `Your ${name} key was rejected by ${name}. Update it to keep using AI features.`
      : e.code === 'PROVIDER_QUOTA'
        ? `Your ${name} account has run out of quota or hit a rate limit. Check billing on your ${name} account, or use a different key.`
        : `Add your ${name} API key to use this feature.`;
  const button = e.code === 'NO_API_KEY' ? 'Add API key' : 'Manage API keys';
  return (
    <div
      role="alert"
      data-testid="api-key-required"
      className={`flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200 ${className}`}
    >
      <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="flex-1 min-w-[12rem]">{message}</span>
      <button
        type="button"
        onClick={() => openPanel(provider)}
        className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 focus:outline-none focus:ring-2 focus:ring-amber-500"
      >
        {button}
      </button>
    </div>
  );
};

export default ApiKeyRequired;

/**
 * Per-panel helper: `const { keyError, captureKeyError, clearKeyError } = useKeyError();`
 * In a catch block: `if (!captureKeyError(err)) setError(msg);` then render `<ApiKeyRequired error={keyError} />`.
 */
export function useKeyError() {
  const [keyError, setKeyError] = React.useState<unknown>(null);
  const captureKeyError = React.useCallback((err: unknown): boolean => {
    if (isApiKeyError(err)) {
      setKeyError(err);
      return true;
    }
    setKeyError(null);
    return false;
  }, []);
  const clearKeyError = React.useCallback(() => setKeyError(null), []);
  return { keyError, captureKeyError, clearKeyError };
}
