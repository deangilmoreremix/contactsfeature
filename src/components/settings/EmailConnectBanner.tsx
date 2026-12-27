import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mail } from 'lucide-react';
import { emailConnectionService } from '../../services/emailConnectionService';
import { EMAIL_KEY_CHANGED_EVENT, EMAIL_KEY_REQUIRED_EVENT } from '../../utils/emailKeyRequired';
import { SettingsModal } from '../modals/SettingsModal';

type Props = {
  /** Only check while the surface is visible. */
  active?: boolean;
};

/**
 * Shown where a user composes email when they have not connected their own email account (BYOK).
 * It appears after the first status check, and again whenever a send is blocked. Clicking the
 * button opens Settings on the Email tab.
 */
export const EmailConnectBanner: React.FC<Props> = ({ active = true }) => {
  const [missing, setMissing] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const check = useCallback(async () => {
    try {
      const status = await emailConnectionService.getStatus();
      setMissing(!status.connected);
    } catch {
      // Not signed in or offline: other banners explain that. Do not claim email is missing.
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    void check();
    const onRequired = () => setMissing(true);
    const onChanged = () => void check();
    window.addEventListener(EMAIL_KEY_REQUIRED_EVENT, onRequired);
    window.addEventListener(EMAIL_KEY_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(EMAIL_KEY_REQUIRED_EVENT, onRequired);
      window.removeEventListener(EMAIL_KEY_CHANGED_EVENT, onChanged);
    };
  }, [active, check]);

  return (
    <>
      {missing && (
        <div
          role="alert"
          data-testid="email-connect-banner"
          className="mb-3 px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-sm flex items-center justify-between gap-3 dark:bg-blue-900/20 dark:border-blue-700 dark:text-blue-200"
        >
          <span className="flex items-center gap-2">
            <Mail className="w-4 h-4 shrink-0" />
            Connect your own email account to send email. AI drafting works without it.
          </span>
          <button type="button" className="underline whitespace-nowrap" onClick={() => setShowSettings(true)}>
            Connect email
          </button>
        </div>
      )}
      {/* Portalled to <body> so it is not clipped or trapped by a parent modal (e.g. the quick composer). */}
      {createPortal(
        <SettingsModal isOpen={showSettings} onClose={() => setShowSettings(false)} initialTab="email" />,
        document.body
      )}
    </>
  );
};
