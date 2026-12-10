/**
 * Email delivery through the configured provider (Resend or SendGrid).
 * If neither is configured this throws NoProviderError. It never reports a
 * message as sent when nothing was delivered.
 */
const { fetchWithTimeout } = require('./_fetchWithRetry');

class NoProviderError extends Error {
  constructor() {
    super('No email provider configured (set RESEND_API_KEY or SENDGRID_API_KEY)');
    this.name = 'NoProviderError';
  }
}

function hasEmailProvider() {
  return Boolean(process.env.RESEND_API_KEY || process.env.SENDGRID_API_KEY);
}

/** email: { to_email, subject, body_html?, body_text? } */
async function sendEmailViaProvider(email) {
  const resendKey = process.env.RESEND_API_KEY;
  const sendgridKey = process.env.SENDGRID_API_KEY;
  const fromEmail = process.env.SDR_FROM_EMAIL || process.env.FROM_EMAIL || 'noreply@smartcrm.app';
  const fromName = process.env.SDR_FROM_NAME || 'SmartCRM';

  if (resendKey) {
    const response = await fetchWithTimeout(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: `${fromName} <${fromEmail}>`,
          to: [email.to_email],
          subject: email.subject,
          html: email.body_html,
          text: email.body_text,
        }),
      },
      15000
    );
    if (!response.ok) throw new Error(`Resend API error: ${response.status}`);
    const result = await response.json();
    return { provider: 'resend', messageId: result.id };
  }

  if (sendgridKey) {
    const response = await fetchWithTimeout(
      'https://api.sendgrid.com/v3/mail/send',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sendgridKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: email.to_email }] }],
          from: { email: fromEmail, name: fromName },
          subject: email.subject,
          content: [
            { type: 'text/plain', value: email.body_text || email.body_html },
            { type: 'text/html', value: email.body_html || email.body_text },
          ],
        }),
      },
      15000
    );
    if (!response.ok) throw new Error(`SendGrid API error: ${response.status}`);
    return { provider: 'sendgrid', messageId: response.headers.get('x-message-id') || '' };
  }

  throw new NoProviderError();
}

module.exports = { NoProviderError, hasEmailProvider, sendEmailViaProvider };
