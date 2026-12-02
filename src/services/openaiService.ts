// AI helpers for contact research and analysis, routed through the authenticated server-side
// Responses API proxy. Errors propagate to callers; no placeholder data is ever returned.
import { ContactEnrichmentData, aiEnrichmentService } from './aiEnrichmentService';
import { aiJson } from './aiResponsesClient';
import { logger } from './logger.service';

interface ContactAnalysisResult {
  score: number;
  insights: string[];
  recommendations: string[];
  riskFactors: string[];
  opportunities: string[];
}

const strArr = { type: 'array', items: { type: 'string' } };

export const useOpenAI = () => {
  const analyzeContact = async (contact: any): Promise<ContactAnalysisResult> => {
    logger.info(`Analyzing contact: ${contact?.name}`);
    return aiJson<ContactAnalysisResult>({
      task: 'analysis',
      instructions:
        'You are a B2B sales analyst. Score (0-100) how promising this contact is and list insights, recommendations, risk factors and opportunities. Base everything only on the data provided.',
      input: JSON.stringify(contact),
      schemaName: 'contact_analysis',
      schema: {
        type: 'object',
        properties: {
          score: { type: 'number' },
          insights: strArr,
          recommendations: strArr,
          riskFactors: strArr,
          opportunities: strArr,
        },
        required: ['score', 'insights', 'recommendations', 'riskFactors', 'opportunities'],
        additionalProperties: false,
      },
    });
  };

  const generateEmailTemplate = async (contact: any, purpose: string) => {
    return aiJson<{ subject: string; body: string }>({
      task: 'communication',
      instructions:
        'You are an expert sales copywriter. Write a concise, professional, personalized email. Do not invent facts about the recipient.',
      input: `Purpose: ${purpose}\nContact: ${JSON.stringify(contact)}`,
      schemaName: 'email_template',
      schema: {
        type: 'object',
        properties: { subject: { type: 'string' }, body: { type: 'string' } },
        required: ['subject', 'body'],
        additionalProperties: false,
      },
    });
  };

  const researchContactByEmail = async (email: string): Promise<ContactEnrichmentData> =>
    aiEnrichmentService.enrichContactByEmail(email);

  return { analyzeContact, generateEmailTemplate, researchContactByEmail };
};
