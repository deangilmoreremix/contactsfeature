/**
 * BYOK email: mail goes out through the user's own Resend/SendGrid account. When a function replies
 * 428 { code: 'email_key_required' } (nothing connected, or the saved key is unreadable) or
 * 401/403 { code: 'email_key_rejected' } (the provider refused the key), the fetch helper throws
 * this error so every existing error display shows one clear instruction.
 */
export const EMAIL_KEY_REQUIRED_EVENT = 'smartcrm:email-key-required';
export const EMAIL_KEY_CHANGED_EVENT = 'smartcrm:email-key-changed';
export const EMAIL_KEY_REQUIRED_MESSAGE = 'Connect your email in Settings to send email.';

export class EmailKeyRequiredError extends Error {
  readonly code = 'email_key_required';

  constructor(message: string = EMAIL_KEY_REQUIRED_MESSAGE) {
    super(message);
    this.name = 'EmailKeyRequiredError';
  }
}

export const isEmailKeyRequiredError = (err: unknown): err is EmailKeyRequiredError =>
  err instanceof EmailKeyRequiredError ||
  (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'email_key_required');

/** Tell the UI (banner) that a send was blocked because email is not connected. */
export const notifyEmailKeyRequired = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EMAIL_KEY_REQUIRED_EVENT));
};

/** Tell the UI the saved email connection changed so it can refresh its status. */
export const notifyEmailKeyChanged = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EMAIL_KEY_CHANGED_EVENT));
};
