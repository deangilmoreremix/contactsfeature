import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle, Eye, EyeOff, Loader2, Mail, Trash2 } from 'lucide-react';
import {
  emailConnectionService,
  type EmailConnectionStatus,
  type EmailProviderId,
} from '../../services/emailConnectionService';

const PROVIDER_INFO: Record<EmailProviderId, { label: string; placeholder: string; help: string }> = {
  resend: {
    label: 'Resend',
    placeholder: 're_...',
    help: 'Create an API key in your Resend dashboard (Sending access is enough) and verify the domain you send from.',
  },
  sendgrid: {
    label: 'SendGrid',
    placeholder: 'SG....',
    help: 'Create an API key with the "Mail Send" permission and verify the sender or domain you send from.',
  },
};

/**
 * BYOK email settings: the user connects their own Resend or SendGrid account. The API key is sent
 * once to the server, verified with the provider, and stored encrypted. Only the last four
 * characters ever come back to the browser.
 */
export const EmailConnectionSettings: React.FC = () => {
  const [status, setStatus] = useState<EmailConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [provider, setProvider] = useState<EmailProviderId>('resend');
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [fromEmail, setFromEmail] = useState('');
  const [fromName, setFromName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const applyStatus = useCallback((next: EmailConnectionStatus) => {
    setStatus(next);
    if (next.connected) {
      if (next.provider) setProvider(next.provider);
      setFromEmail(next.fromEmail ?? '');
      setFromName(next.fromName ?? '');
    }
  }, []);

  const load = useCallback(async () => {
    try {
      applyStatus(await emailConnectionService.getStatus());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your email settings');
    } finally {
      setLoading(false);
    }
  }, [applyStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (task: () => Promise<EmailConnectionStatus>, done: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      applyStatus(await task());
      setNotice(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const connected = !!status?.connected;
  const info = PROVIDER_INFO[provider];

  const handleConnect = async () => {
    const ok = await run(
      () => emailConnectionService.connect({ provider, apiKey: keyInput, fromEmail, fromName }),
      'Email connected. Messages will be sent from your own account.'
    );
    if (ok) {
      setKeyInput('');
      setShowKey(false);
    }
  };

  const senderChanged =
    connected && (fromEmail.trim() !== (status?.fromEmail ?? '') || fromName.trim() !== (status?.fromName ?? ''));

  return (
    <div className="rounded-lg border border-gray-200 p-4 space-y-4" data-testid="email-connection-settings">
      <div className="flex items-center gap-2">
        <Mail className="w-4 h-4 text-blue-600" />
        <h4 className="text-sm font-semibold text-gray-900">Your email account</h4>
      </div>
      <p className="text-xs text-gray-500">
        Emails are sent through your own Resend or SendGrid account, from an address you have verified there.
        Your API key is checked with the provider, stored encrypted, and used only to send your own email. It is
        never shown again after you save it.
      </p>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      ) : (
        <>
          {connected ? (
            <div className="flex items-center justify-between rounded-md bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              <span className="flex items-center gap-2" data-testid="email-connected">
                <CheckCircle className="w-4 h-4" />
                {PROVIDER_INFO[status?.provider ?? 'resend'].label} connected (key ends in {status?.last4 ?? '••••'}),
                sending from {status?.fromEmail}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => emailConnectionService.disconnect(), 'Email disconnected.')}
                className="flex items-center gap-1 text-red-600 hover:underline disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" /> Disconnect
              </button>
            </div>
          ) : (
            <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
              Not connected. Sending email is turned off until you connect your own account.
            </div>
          )}

          <div>
            <label htmlFor="email-provider-select" className="block text-sm font-medium text-gray-700 mb-1">Provider</label>
            <select
              id="email-provider-select"
              value={provider}
              disabled={busy}
              onChange={(e) => setProvider(e.target.value as EmailProviderId)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              {(status?.providers ?? (['resend', 'sendgrid'] as EmailProviderId[])).map((p) => (
                <option key={p} value={p}>{PROVIDER_INFO[p].label}</option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">{info.help}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="email-from-address" className="block text-sm font-medium text-gray-700 mb-1">From address</label>
              <input
                id="email-from-address"
                type="email"
                autoComplete="off"
                value={fromEmail}
                onChange={(e) => setFromEmail(e.target.value)}
                placeholder="you@yourdomain.com"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
            <div>
              <label htmlFor="email-from-name" className="block text-sm font-medium text-gray-700 mb-1">From name (optional)</label>
              <input
                id="email-from-name"
                type="text"
                autoComplete="off"
                maxLength={80}
                value={fromName}
                onChange={(e) => setFromName(e.target.value)}
                placeholder="Your name or company"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
          </div>

          {senderChanged && (
            <button
              type="button"
              disabled={busy || !fromEmail.trim()}
              onClick={() => void run(() => emailConnectionService.updateSender(fromEmail, fromName), 'Sender updated.')}
              className="px-3 py-1.5 rounded-lg border border-blue-600 text-blue-700 text-sm font-medium hover:bg-blue-50 disabled:opacity-50"
            >
              Update sender
            </button>
          )}

          <div>
            <label htmlFor="email-api-key" className="block text-sm font-medium text-gray-700 mb-1">
              {connected ? `Replace ${info.label} API key` : `${info.label} API key`}
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="email-api-key"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder={info.placeholder}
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
                disabled={busy || !keyInput.trim() || !fromEmail.trim()}
                onClick={() => void handleConnect()}
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                {connected ? 'Save key' : 'Connect'}
              </button>
            </div>
          </div>
        </>
      )}

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {notice && !error && <p role="status" className="text-sm text-green-700">{notice}</p>}
    </div>
  );
};
