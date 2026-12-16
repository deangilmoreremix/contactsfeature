import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle, Eye, EyeOff, Key, Loader2, Trash2 } from 'lucide-react';
import { aiKeyService, type AiKeyStatus } from '../../services/aiKeyService';

/**
 * BYOK settings: the user pastes their own OpenAI API key. It is sent once to the server, verified,
 * and stored encrypted. Only the last four characters ever come back to the browser.
 */
export const AiKeySettings: React.FC = () => {
  const [status, setStatus] = useState<AiKeyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await aiKeyService.getStatus());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your AI settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (task: () => Promise<AiKeyStatus>, done: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setStatus(await task());
      setNotice(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    const value = keyInput.trim();
    if (!value) return;
    await run(() => aiKeyService.saveKey(value, status?.model), 'Key verified and saved.');
    setKeyInput('');
    setShowKey(false);
  };

  return (
    <div className="rounded-lg border border-gray-200 p-4 space-y-4" data-testid="ai-key-settings">
      <div className="flex items-center gap-2">
        <Key className="w-4 h-4 text-blue-600" />
        <h4 className="text-sm font-semibold text-gray-900">Your OpenAI API key</h4>
      </div>
      <p className="text-xs text-gray-500">
        AI features run on your own OpenAI account. Your key is checked with OpenAI, stored encrypted, and used
        only for your own requests. It is never shown again after you save it.
      </p>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      ) : (
        <>
          {status?.hasKey ? (
            <div className="flex items-center justify-between rounded-md bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              <span className="flex items-center gap-2" data-testid="ai-key-saved">
                <CheckCircle className="w-4 h-4" />
                Key saved (ends in {status.last4 ?? '••••'})
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => aiKeyService.removeKey(), 'Key removed.')}
                className="flex items-center gap-1 text-red-600 hover:underline disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </button>
            </div>
          ) : (
            <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
              No key saved yet. AI features are turned off until you add one.
            </div>
          )}

          <div>
            <label htmlFor="openai-key-input" className="block text-sm font-medium text-gray-700 mb-1">
              {status?.hasKey ? 'Replace key' : 'OpenAI API key'}
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="openai-key-input"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="sk-..."
                  className="w-full px-3 py-2 pr-10 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <button
                  type="button"
                  aria-label={showKey ? 'Hide key' : 'Show key'}
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <button
                type="button"
                disabled={busy || !keyInput.trim()}
                onClick={() => void handleSave()}
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                Save key
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="openai-model-select" className="block text-sm font-medium text-gray-700 mb-1">Model</label>
            <select
              id="openai-model-select"
              value={status?.model ?? ''}
              disabled={busy || !status}
              onChange={(e) => void run(() => aiKeyService.setModel(e.target.value), 'Model updated.')}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              {(status?.models ?? []).map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
        </>
      )}

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {notice && !error && <p role="status" className="text-sm text-green-700">{notice}</p>}
    </div>
  );
};
