import { authedFetch } from '../utils/authedFetch';
import { notifyEmailKeyChanged } from '../utils/emailKeyRequired';

export type EmailProviderId = 'resend' | 'sendgrid';

/** What the server tells the browser about the user's email connection. The API key never comes back. */
export type EmailConnectionStatus = {
  connected: boolean;
  provider: EmailProviderId | null;
  fromEmail: string | null;
  fromName: string | null;
  last4: string | null;
  validatedAt: string | null;
  providers: EmailProviderId[];
};

export type SaveEmailConnectionInput = {
  provider: EmailProviderId;
  apiKey: string;
  fromEmail: string;
  fromName?: string;
};

type Action = 'status' | 'save' | 'update_sender' | 'remove';

async function callEmailKey(action: Action, extra: Record<string, unknown> = {}): Promise<EmailConnectionStatus> {
  const res = await authedFetch('/.netlify/functions/email-key', {
    method: 'POST',
    body: JSON.stringify({ action, ...extra }),
  });
  const data = await res.json().catch(() => ({})) as Partial<EmailConnectionStatus> & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as EmailConnectionStatus;
}

export const emailConnectionService = {
  getStatus: () => callEmailKey('status'),

  async connect(input: SaveEmailConnectionInput): Promise<EmailConnectionStatus> {
    const status = await callEmailKey('save', {
      provider: input.provider,
      apiKey: input.apiKey.trim(),
      fromEmail: input.fromEmail.trim(),
      fromName: input.fromName?.trim() ?? '',
    });
    notifyEmailKeyChanged();
    return status;
  },

  async updateSender(fromEmail: string, fromName: string): Promise<EmailConnectionStatus> {
    const status = await callEmailKey('update_sender', { fromEmail: fromEmail.trim(), fromName: fromName.trim() });
    notifyEmailKeyChanged();
    return status;
  },

  async disconnect(): Promise<EmailConnectionStatus> {
    const status = await callEmailKey('remove');
    notifyEmailKeyChanged();
    return status;
  },
};
