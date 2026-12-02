/**
 * GPT-5.2 Enrichment Service
 * Contact enrichment + SDR insights through the authenticated server-side Responses API proxy
 * (live web search, structured output). Errors propagate; no placeholder data is returned.
 */

import { logger } from './logger.service';
import { aiRespond } from './aiResponsesClient';

export interface EnrichmentResult {
  contact: {
    firstName?: string;
    lastName?: string;
    title?: string;
    company?: string;
    industry?: string;
    location?: {
      city?: string;
      state?: string;
      country?: string;
    };
    socialProfiles?: {
      linkedin?: string;
      twitter?: string;
      website?: string;
    };
    bio?: string;
  };
  company: {
    name: string;
    industry: string;
    size: string;
    revenue?: string;
    growth?: string;
    keyProducts: string[];
    recentNews: Array<{
      title: string;
      date: string;
      impact: 'high' | 'medium' | 'low';
    }>;
    competitors: string[];
  };
  insights: {
    painPoints: string[];
    opportunities: string[];
    decisionFactors: string[];
    timeline: string;
    budget: string;
  };
  sdrRecommendations: {
    approach: string;
    talkingPoints: string[];
    objections: string[];
    nextSteps: string[];
  };
  metadata: {
    confidence: number;
    reasoningEffort: string;
    toolsUsed: string[];
    processingTime: number;
    model: string;
  };
}

export interface EnrichmentOptions {
  reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh';
  includeCompanyResearch?: boolean;
  includeContactResearch?: boolean;
  includeSDRInsights?: boolean;
  /** @deprecated Context memory is no longer kept client-side. */
  useContext?: boolean;
  previousResponseId?: string;
}

const str = { type: 'string' } as const;
const strArr = { type: 'array', items: { type: 'string' } } as const;

const ENRICHMENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['contact', 'company', 'insights', 'sdrRecommendations', 'confidence'],
  properties: {
    contact: {
      type: 'object',
      additionalProperties: false,
      required: ['firstName', 'lastName', 'title', 'company', 'industry', 'city', 'state', 'country', 'linkedin', 'twitter', 'website', 'bio'],
      properties: {
        firstName: { type: ['string', 'null'] }, lastName: { type: ['string', 'null'] },
        title: { type: ['string', 'null'] }, company: { type: ['string', 'null'] },
        industry: { type: ['string', 'null'] }, city: { type: ['string', 'null'] },
        state: { type: ['string', 'null'] }, country: { type: ['string', 'null'] },
        linkedin: { type: ['string', 'null'] }, twitter: { type: ['string', 'null'] },
        website: { type: ['string', 'null'] }, bio: { type: ['string', 'null'] },
      },
    },
    company: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'industry', 'size', 'revenue', 'growth', 'keyProducts', 'recentNews', 'competitors'],
      properties: {
        name: str, industry: str, size: str,
        revenue: { type: ['string', 'null'] }, growth: { type: ['string', 'null'] },
        keyProducts: strArr,
        recentNews: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'date', 'impact'],
            properties: { title: str, date: str, impact: { type: 'string', enum: ['high', 'medium', 'low'] } },
          },
        },
        competitors: strArr,
      },
    },
    insights: {
      type: 'object',
      additionalProperties: false,
      required: ['painPoints', 'opportunities', 'decisionFactors', 'timeline', 'budget'],
      properties: { painPoints: strArr, opportunities: strArr, decisionFactors: strArr, timeline: str, budget: str },
    },
    sdrRecommendations: {
      type: 'object',
      additionalProperties: false,
      required: ['approach', 'talkingPoints', 'objections', 'nextSteps'],
      properties: { approach: str, talkingPoints: strArr, objections: strArr, nextSteps: strArr },
    },
    confidence: { type: 'number' },
  },
} as const;

const SYSTEM_INSTRUCTIONS = `You are an expert AI sales intelligence assistant specializing in contact enrichment and SDR research.
Research the contact and their company on the web and provide actionable sales intelligence.
- Only state facts you can support from sources; use null / "Unknown" / empty arrays when information is not found. Never invent people, products or news.
- For budget and timeline give a reasoned estimate and say it is an estimate.
- "confidence" is 0-100: how sure you are the information is about the right person and company.`;

const effortToTask = (effort?: string): 'research' | 'analysis' | 'communication' =>
  effort === 'low' ? 'communication' : 'research';

const nn = <T>(v: T | null | undefined): T | undefined => (v === null || v === undefined || (v as any) === '' ? undefined : v);

class GPT52EnrichmentService {
  /**
   * Enrich a contact using live web research. Throws (AIRequestError or Error) on failure.
   */
  async enrichContact(
    contactData: {
      email?: string;
      firstName?: string;
      lastName?: string;
      name?: string;
      company?: string;
      title?: string;
      linkedin?: string;
    },
    options: EnrichmentOptions = {}
  ): Promise<EnrichmentResult> {
    const startTime = Date.now();
    const contactName = contactData.name || `${contactData.firstName || ''} ${contactData.lastName || ''}`.trim();

    logger.info('Starting contact enrichment', { contact: contactName, company: contactData.company });

    try {
      const sections = [
        options.includeContactResearch !== false ? 'contact details (title, bio, location, social profiles)' : null,
        options.includeCompanyResearch !== false ? 'company information (industry, size, products, competitors, recent news)' : null,
        'sales insights (pain points, opportunities, decision factors, timeline, budget)',
        options.includeSDRInsights !== false ? 'SDR recommendations (approach, talking points, likely objections, next steps)' : null,
      ].filter(Boolean);

      const result = await aiRespond<any>({
        task: effortToTask(options.reasoningEffort),
        instructions: SYSTEM_INSTRUCTIONS,
        input: `Enrich this contact.\n\nContact information:\n${JSON.stringify(contactData, null, 2)}\n\nProvide: ${sections.join('; ')}.`,
        webSearch: { searchContextSize: 'medium' },
        jsonSchema: { name: 'contact_enrichment_result', schema: ENRICHMENT_SCHEMA as unknown as Record<string, unknown>, strict: true },
        maxOutputTokens: 8000,
        ...(options.previousResponseId ? { previousResponseId: options.previousResponseId } : {}),
      });

      if (!result.json) throw new Error('The AI did not return enrichment data.');
      const normalized = this.normalizeResult(result.json, contactData, result.model, options.reasoningEffort || 'high');
      normalized.metadata.processingTime = Date.now() - startTime;

      logger.info('Contact enrichment completed', {
        contact: contactName,
        confidence: normalized.metadata.confidence,
        processingTime: normalized.metadata.processingTime,
      });
      return normalized;
    } catch (error) {
      logger.error('Contact enrichment failed', error as Error, { contact: contactName, company: contactData.company });
      throw error;
    }
  }

  /** Generate SDR insights for a contact. */
  async generateSDRInsights(
    contactName: string,
    companyName: string,
    _context: string = ''
  ): Promise<EnrichmentResult> {
    return this.enrichContact(
      { name: contactName, company: companyName },
      { reasoningEffort: 'xhigh', includeCompanyResearch: true, includeContactResearch: true, includeSDRInsights: true }
    );
  }

  /** Quick, concise enrichment using the fast tier. */
  async quickEnrich(contactData: { email?: string; name?: string; company?: string }): Promise<Partial<EnrichmentResult>> {
    return this.enrichContact(contactData, {
      reasoningEffort: 'low',
      includeSDRInsights: false,
    });
  }

  private normalizeResult(parsed: any, contactData: any, model: string, effort: string): EnrichmentResult {
    const c = parsed.contact || {};
    const co = parsed.company || {};
    const location = {
      ...(nn(c.city) ? { city: c.city } : {}),
      ...(nn(c.state) ? { state: c.state } : {}),
      ...(nn(c.country) ? { country: c.country } : {}),
    };
    const socialProfiles = {
      ...(nn(c.linkedin) ?? contactData.linkedin ? { linkedin: nn(c.linkedin) ?? contactData.linkedin } : {}),
      ...(nn(c.twitter) ? { twitter: c.twitter } : {}),
      ...(nn(c.website) ? { website: c.website } : {}),
    };

    return {
      contact: {
        ...(nn(c.firstName) ?? contactData.firstName ? { firstName: nn(c.firstName) ?? contactData.firstName } : {}),
        ...(nn(c.lastName) ?? contactData.lastName ? { lastName: nn(c.lastName) ?? contactData.lastName } : {}),
        ...(nn(c.title) ?? contactData.title ? { title: nn(c.title) ?? contactData.title } : {}),
        ...(nn(c.company) ?? contactData.company ? { company: nn(c.company) ?? contactData.company } : {}),
        ...(nn(c.industry) ?? nn(co.industry) ? { industry: nn(c.industry) ?? nn(co.industry) } : {}),
        ...(Object.keys(location).length ? { location } : {}),
        ...(Object.keys(socialProfiles).length ? { socialProfiles } : {}),
        ...(nn(c.bio) ? { bio: c.bio } : {}),
      },
      company: {
        name: co.name || contactData.company || '',
        industry: co.industry || '',
        size: co.size || '',
        ...(nn(co.revenue) ? { revenue: co.revenue } : {}),
        ...(nn(co.growth) ? { growth: co.growth } : {}),
        keyProducts: co.keyProducts || [],
        recentNews: co.recentNews || [],
        competitors: co.competitors || [],
      },
      insights: {
        painPoints: parsed.insights?.painPoints || [],
        opportunities: parsed.insights?.opportunities || [],
        decisionFactors: parsed.insights?.decisionFactors || [],
        timeline: parsed.insights?.timeline || '',
        budget: parsed.insights?.budget || '',
      },
      sdrRecommendations: {
        approach: parsed.sdrRecommendations?.approach || '',
        talkingPoints: parsed.sdrRecommendations?.talkingPoints || [],
        objections: parsed.sdrRecommendations?.objections || [],
        nextSteps: parsed.sdrRecommendations?.nextSteps || [],
      },
      metadata: {
        confidence: Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0))),
        reasoningEffort: effort,
        toolsUsed: ['web_search'],
        processingTime: 0,
        model,
      },
    };
  }
}

export const gpt52EnrichmentService = new GPT52EnrichmentService();
