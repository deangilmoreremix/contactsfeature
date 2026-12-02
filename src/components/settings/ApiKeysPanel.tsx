import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, TestTube, Trash2, XCircle } from 'lucide-react';
import {
  deleteApiKey,
  listApiKeys,
  saveApiKey,
  testApiKey,
  type ApiKeyProvider,
  type ApiKeyStatus,
} from '../../services/apiKeysService';
import { errorMessage } from '../../utils/authedFetch';
import { useApiKeyPromptStore } from '../../store/apiKeyPromptStore';

interface ProviderInfo {
  id: ApiKeyProvider;
  name: string;
  required: boolean;
  blurb: string;
  linkText: string;
  linkHref: string;
  placeholder: string;
}

const PROVIDERS: ProviderInfo[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    required: true,
    blurb: 'Required for all AI features: enrichment, emails, SDR agents, insights and more.',
    linkText: 'Create a key at platform.openai.com/api-keys',
    linkHref: 'https://platform.openai.com/api-keys',
    placeholder: 'sk-...',
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    required: false,
    blurb: 'Optional. Used for voice features; if not set, voice falls back to your OpenAI key.',
    linkText: 'Create a key at elevenlabs.io/app/settings/api-keys',
    linkHref: 'https://elevenlabs.io/app/settings/api-keys',
    placeholder: 'Paste your ElevenLabs key',
  },
];

type Feedback = { kind: 'success' | 'error'; text: string } | null;

const ProviderCard: React.FC<{
  info: ProviderInfo;
  status?: ApiKeyStatus;
  highlighted: boolean;
  onChanged: () => void;
}> = ({ info, status, highlighted, onChanged }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'test' | 'delete'>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [confirming, setConfirming] = useState(false);
  const inputId = `api-key-${info.id}`;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = value.trim();
    if (!key) {
      setFeedback({ kind: 'error', text: `Enter your ${info.name} API key first.` });
      return;
    }
    setBusy('save');
    setFeedback(null);
    // The key leaves component state as soon as it is handed to the request.
    setValue('');
    setShow(false);
    try {
      const saved = await saveApiKey(info.id, key);
      setFeedback({ kind: 'success', text: `${info.name} key verified and saved (ends in ${saved.hint}).` });
      onChanged();
    } catch (err) {
      setFeedback({ kind: 'error', text: errorMessage(err, 'Could not save the key.') });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy('test');
    setFeedback(null);
    try {
      const r = await testApiKey(info.id);
      setFeedback({ kind: r.ok ? 'success' : 'error', text: r.message });
    } catch (err) {
      setFeedback({ kind: 'error', text: errorMessage(err, 'Could not test the key.') });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('delete');
    setFeedback(null);
    try {
      await deleteApiKey(info.id);
      setConfirming(false);
      setFeedback({ kind: 'success', text: `${info.name} key removed.` });
      onChanged();
    } catch (err) {
      setFeedback({ kind: 'error', text: errorMessage(err, 'Could not remove the key.') });
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (highlighted) inputRef.current?.focus();
  }, [highlighted]);

  return (
    <section
      aria-label={`${info.name} API key`}
      className={`rounded-xl border p-4 bg-white dark:bg-gray-800 ${
        highlighted ? 'border-amber-400 ring-2 ring-amber-300 dark:ring-amber-600' : 'border-gray-200 dark:border-gray-700'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-white">
            <KeyRound className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            {info.name}
            <span className="text-xs font-normal text-gray-500 dark:text-gray-400">{info.required ? '(required)' : '(optional)'}</span>
          </h4>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">{info.blurb}</p>
        </div>
        <span
          data-testid={`status-${info.id}`}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
            status
              ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300'
              : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
          }`}
        >
          {status ? <CheckCircle className="h-3 w-3" aria-hidden="true" /> : <XCircle className="h-3 w-3" aria-hidden="true" />}
          {status ? `Connected …${status.hint}` : 'Not set'}
        </span>
      </div>

      <form onSubmit={save} className="mt-3 space-y-2" autoComplete="off">
        <label htmlFor={inputId} className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          {status ? `Replace ${info.name} key` : `${info.name} API key`}
        </label>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <input
              ref={inputRef}
              id={inputId}
              name={`${info.id}-key-${Math.random().toString(36).slice(2, 8)}`}
              type={show ? 'text' : 'password'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={info.placeholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-lpignore="true"
              disabled={busy !== null}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 pr-10 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? 'Hide key' : 'Show key'}
              className="absolute inset-y-0 right-0 px-3 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
            >
              {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <button
            type="submit"
            disabled={busy !== null || !value.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy === 'save' ? 'Verifying…' : 'Save & verify'}
          </button>
        </div>
      </form>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {status && (
          <>
            <button
              type="button"
              onClick={test}
              disabled={busy !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <TestTube className="h-4 w-4" aria-hidden="true" />}
              Test
            </button>
            {!confirming ? (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                disabled={busy !== null}
                className="inline-flex items-center gap-2 rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-700 dark:text-red-300 dark:hover:bg-red-900/20"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Remove
              </button>
            ) : (
              <span className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                Remove your {info.name} key?
                <button
                  type="button"
                  onClick={remove}
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {busy === 'delete' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Confirm remove
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  disabled={busy !== null}
                  className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm dark:border-gray-600"
                >
                  Cancel
                </button>
              </span>
            )}
          </>
        )}
      </div>

      {feedback && (
        <div
          role="alert"
          className={`mt-3 rounded-lg border p-2.5 text-sm ${
            feedback.kind === 'success'
              ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-700 dark:bg-green-900/20 dark:text-green-300'
              : 'border-red-200 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
        <a href={info.linkHref} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline dark:text-blue-400">
          {info.linkText}
        </a>
      </p>
    </section>
  );
};

/** Bring-your-own-key settings: OpenAI (required) and ElevenLabs (optional). Keys live encrypted on the server. */
export const ApiKeysPanel: React.FC = () => {
  const highlight = useApiKeyPromptStore((s) => s.provider);
  const bumpVersion = useApiKeyPromptStore((s) => s.bumpVersion);
  const [keys, setKeys] = useState<ApiKeyStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setKeys(await listApiKeys());
    } catch (e) {
      setLoadError(errorMessage(e, 'Could not load your API keys.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const changed = () => {
    void load();
    bumpVersion();
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-900 dark:bg-blue-900/20 dark:text-blue-200">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          Smart CRM uses your own provider accounts, so AI usage is billed by them. Your keys are encrypted on our server
          and never shown again after you save them; only the last 4 characters are displayed.
        </p>
      </div>

      {loading && (
        <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading your keys…
        </div>
      )}
      {loadError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-300">
          {loadError}
        </div>
      )}

      {!loading &&
        PROVIDERS.map((p) => (
          <ProviderCard
            key={p.id}
            info={p}
            status={keys.find((k) => k.provider === p.id)}
            highlighted={highlight === p.id}
            onChanged={changed}
          />
        ))}
    </div>
  );
};

export default ApiKeysPanel;
