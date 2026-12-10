// Contact analysis, email drafting and email research. All AI runs server-side
// (authenticated Netlify functions on GPT-5.2); failures throw, nothing is faked.
import { ContactEnrichmentData } from './aiEnrichmentService';
import { logger } from './logger.service';
import { authedFetch } from '../utils/authedFetch';

export interface ContactAnalysisResult {
  score: number;
  insights: string[];
  recommendations: string[];
  riskFactors: string[];
  opportunities: string[];
}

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

export const useOpenAI = () => {
  const analyzeContact = async (contact: { name?: string }): Promise<ContactAnalysisResult> => {
    logger.info(`Analyzing contact: ${contact.name}`);
    return postJson<ContactAnalysisResult>('openai-contact-analysis', { contact, analysisType: 'full' });
  };

  const generateEmailTemplate = async (
    contact: { name?: string },
    purpose: string
  ): Promise<{ subject: string; body: string }> => {
    const result = await postJson<{ subject: string; body: string }>('openai-email-template', {
      contact,
      purpose,
      templateType: 'professional',
    });
    return { subject: result.subject, body: result.body };
  };

  const researchContactByEmail = async (email: string): Promise<ContactEnrichmentData> => {
    logger.info(`Researching contact by email: ${email}`);
    const result = await postJson<ContactEnrichmentData>('contact-research', { email });
    return { ...result, email };
  };

  return { analyzeContact, generateEmailTemplate, researchContactByEmail };
};
