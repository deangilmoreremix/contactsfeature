// Contact research and message drafting. Despite the legacy file name this no
// longer uses Gemini: everything runs on GPT-5.2 through authenticated Netlify
// functions. Failures throw; no placeholder data is returned.
import { ContactEnrichmentData } from './aiEnrichmentService';
import { logger } from './logger.service';
import { authedFetch } from '../utils/authedFetch';

async function postJson<T>(fn: string, payload: unknown): Promise<T> {
  const response = await authedFetch(`/.netlify/functions/${fn}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(detail?.error || `${fn} failed (${response.status})`);
  }
  return (await response.json()) as T;
}

class ContactResearchService {
  async researchContactByName(firstName: string, lastName: string, company?: string): Promise<ContactEnrichmentData> {
    logger.info(`Researching contact: ${firstName} ${lastName}${company ? ` at ${company}` : ''}`);
    return postJson<ContactEnrichmentData>('contact-research', {
      firstName,
      lastName,
      ...(company ? { company } : {}),
    });
  }

  async researchContactByLinkedIn(linkedinUrl: string): Promise<ContactEnrichmentData> {
    logger.info(`Researching LinkedIn profile: ${linkedinUrl}`);
    return postJson<ContactEnrichmentData>('contact-research', { linkedinUrl });
  }

  async generatePersonalizedMessage(
    contact: { name?: string },
    messageType: 'email' | 'linkedin' | 'cold-outreach'
  ): Promise<string> {
    const result = await postJson<{ subject: string; body: string }>('openai-email-template', {
      contact,
      purpose: messageType,
      templateType: 'creative',
    });
    return result.body || result.subject;
  }
}

export const geminiService = new ContactResearchService();
