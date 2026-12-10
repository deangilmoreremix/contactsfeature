/**
 * Provider-free SMS helpers.
 *
 * SmartCRM does not use an SMS gateway. Messages are composed in the app and
 * handed to the user's own device through an `sms:` link, so there is no
 * provider configuration, no per-message cost and no server-side sending.
 */

export interface PhoneValidation {
  isValid: boolean;
  formatted?: string;
  error?: string;
}

/** Characters per single-part SMS (GSM-7). Longer messages are split by the carrier. */
export const SMS_SEGMENT_LENGTH = 160;

export const countSmsSegments = (message: string): number =>
  message.length === 0 ? 0 : Math.ceil(message.length / SMS_SEGMENT_LENGTH);

export const validatePhoneNumber = (phoneNumber: string): PhoneValidation => {
  const cleaned = phoneNumber.replace(/\D/g, '');

  if (cleaned.length < 10 || cleaned.length > 15) {
    return { isValid: false, error: 'Phone number must be 10-15 digits' };
  }

  if (phoneNumber.trim().startsWith('+')) {
    return { isValid: true, formatted: `+${cleaned}` };
  }

  // 10 digits is assumed to be a US/Canada number; anything longer is already international.
  return { isValid: true, formatted: cleaned.length === 10 ? `+1${cleaned}` : `+${cleaned}` };
};

/** Build an `sms:` URL. `body` is percent-encoded. */
export const buildSmsLink = (to: string, body: string): string =>
  `sms:${to}?body=${encodeURIComponent(body)}`;

/** Open the device's messaging app with the message prefilled. Browser only. */
export const openSmsLink = (to: string, body: string): void => {
  if (typeof window === 'undefined') {
    throw new Error('SMS links can only be opened in a browser');
  }
  window.location.href = buildSmsLink(to, body);
};
