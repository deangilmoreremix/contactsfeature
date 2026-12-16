/**
 * Sends a composed email to a contact through the send-contact-email Netlify
 * function.
 *
 * That function sends a stored template (it never accepts a free-form
 * recipient), so the composed subject/body is saved as a one-off template owned
 * by the signed-in user, sent, and then removed again. If the server has no
 * email provider configured the function answers 501 and this throws an error
 * with an explicit message instead of reporting a send that did not happen.
 */
import { supabase } from '../lib/supabase';
import { authedFetch } from '../utils/authedFetch';

/** The generated client has no schema types, so describe the two calls used here. */
interface TemplateTable {
  insert(row: Record<string, unknown>): {
    select(columns: string): {
      maybeSingle(): PromiseLike<{ data: { id: string } | null; error: { message: string } | null }>;
    };
  };
  delete(): { eq(column: string, value: string): PromiseLike<unknown> };
}

const templatesTable = (): TemplateTable =>
  (supabase as unknown as { from(table: string): TemplateTable }).from('email_templates');

export const EMAIL_NOT_CONFIGURED_MESSAGE = 'Email sending is not configured on the server';

export interface SendContactEmailInput {
  contactId: string;
  subject: string;
  body: string;
}

export interface SendContactEmailResult {
  provider?: string;
  messageId: string | null;
}

export class EmailNotConfiguredError extends Error {
  constructor() {
    super(EMAIL_NOT_CONFIGURED_MESSAGE);
    this.name = 'EmailNotConfiguredError';
  }
}

export async function sendContactEmail(input: SendContactEmailInput): Promise<SendContactEmailResult> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user) {
    throw new Error('Not authenticated. Please sign in and try again.');
  }

  const { data: template, error: insertError } = await templatesTable()
    .insert({
      user_id: session.user.id,
      name: `One-off send: ${input.subject}`.slice(0, 120),
      subject: input.subject,
      body: input.body,
      category: 'one-off',
      variables: [],
      metadata: { oneOff: true }
    })
    .select('id')
    .maybeSingle();

  if (insertError || !template) {
    throw new Error(`Could not prepare the email: ${insertError?.message ?? 'no template returned'}`);
  }

  try {
    const res = await authedFetch('/.netlify/functions/send-contact-email', {
      method: 'POST',
      body: JSON.stringify({ contact: { id: input.contactId }, templateId: template.id })
    });

    const payload = (await res.json().catch(() => ({}))) as {
      error?: string;
      provider?: string;
      messageId?: string | null;
    };

    if (res.status === 501) throw new EmailNotConfiguredError();
    if (!res.ok) throw new Error(payload.error || `Email send failed (HTTP ${res.status})`);

    return payload.provider !== undefined
      ? { provider: payload.provider, messageId: payload.messageId ?? null }
      : { messageId: payload.messageId ?? null };
  } finally {
    // Best effort: the one-off template has no use after the send attempt.
    await templatesTable().delete().eq('id', template.id);
  }
}

/** mailto: link for the user's own mail app. */
export const buildMailtoLink = (to: string, subject: string, body: string): string =>
  `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
