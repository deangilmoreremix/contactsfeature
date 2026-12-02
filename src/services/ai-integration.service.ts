/**
 * AI Integration Service
 * Enhanced with proper Gemma and Gemini 2.5 Flash model support
 */

import { aiJson } from './aiResponsesClient';
import { aiEnrichmentService } from './aiEnrichmentService';
import { supabase } from '../lib/supabase';
import { isMockContact } from '../utils/mockDataDetection';
import { getDemoAnalysis } from '../demo/aiIntegrationFixtures';
import { validationService } from './validation.service';
import { cacheService } from './cache.service';
import { logger } from './logger.service';
import { rateLimiter } from './rate-limiter.service';
import { Contact } from '../types';
import { ContactEnrichmentData } from './aiEnrichmentService';

export interface AIAnalysisRequest {
  contactId: string;
  contact: Contact;
  analysisTypes: ('scoring' | 'enrichment' | 'categorization' | 'tagging' | 'relationships')[];
  options?: {
    forceRefresh?: boolean;
    provider?: 'openai' | 'gemini' | 'anthropic';
    /** @deprecated Ignored: model tiers are chosen server-side. */
    model?: string;
    includeConfidence?: boolean;
  };
}

export interface AIAnalysisResponse {
  contactId: string;
  score?: number;
  confidence: number;
  insights: string[];
  recommendations: string[];
  categories: string[];
  tags: string[];
  enrichmentData?: ContactEnrichmentData;
  relationships?: ContactRelationship[];
  provider: string;
  model: string;
  timestamp: string;
  processingTime: number;
}

export interface ContactRelationship {
  type: 'colleague' | 'competitor' | 'client' | 'vendor' | 'partner';
  contactId: string;
  contactName: string;
  company: string;
  strength: number; // 0-1
  reason: string;
}

export interface BulkAnalysisRequest {
  contactIds: string[];
  analysisTypes: AIAnalysisRequest['analysisTypes'];
  options?: AIAnalysisRequest['options'];
}

export interface BulkAnalysisResponse {
  results: AIAnalysisResponse[];
  failed: Array<{ contactId: string; error: string }>;
  summary: {
    total: number;
    successful: number;
    failed: number;
    averageScore: number;
    processingTime: number;
  };
}

const ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'number' },
    confidence: { type: 'number' },
    insights: { type: 'array', items: { type: 'string' } },
    recommendations: { type: 'array', items: { type: 'string' } },
    categories: { type: 'array', items: { type: 'string' } },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['score', 'confidence', 'insights', 'recommendations', 'categories', 'tags'],
  additionalProperties: false,
} as const;

type RawAnalysis = Pick<AIAnalysisResponse, 'score' | 'confidence' | 'insights' | 'recommendations' | 'categories' | 'tags'>;

class AIIntegrationService {
  async analyzeContact(request: AIAnalysisRequest): Promise<AIAnalysisResponse> {
    const startTime = Date.now();

    if (!request.contactId || !request.contact) {
      throw new Error('Contact ID and contact data are required');
    }
    if (!request.analysisTypes || request.analysisTypes.length === 0) {
      throw new Error('At least one analysis type is required');
    }

    // Demo contacts keep their canned analysis; real contacts always hit the API.
    if (isMockContact(request.contact).isMockData) {
      return getDemoAnalysis(request.contactId, request.contact);
    }

    const cacheKey = `${request.contactId}_${request.analysisTypes.join('_')}`;
    if (!request.options?.forceRefresh) {
      const cached = cacheService.getAIAnalysis(cacheKey);
      if (cached) {
        logger.debug('AI analysis cache hit', { contactId: request.contactId });
        return cached;
      }
    }

    try {
      logger.info(`Starting AI analysis for contact ${request.contactId}`, { analysisTypes: request.analysisTypes });

      const raw = await aiJson<RawAnalysis>({
        task: 'analysis',
        instructions:
          'You are a B2B sales analyst. Evaluate the contact using ONLY the data provided; do not invent facts. ' +
          'score is a 0-100 lead quality score, confidence is 0-100 reflecting how much data you had. ' +
          'Only include categories/tags when "categorization"/"tagging" is requested, otherwise return empty arrays.',
        input: `Requested analysis: ${request.analysisTypes.join(', ')}\nContact: ${JSON.stringify(request.contact)}`,
        schemaName: 'contact_analysis',
        schema: ANALYSIS_SCHEMA as unknown as Record<string, unknown>,
      });

      const result: AIAnalysisResponse = {
        contactId: request.contactId,
        score: Math.max(0, Math.min(100, Math.round(raw.score ?? 0))),
        confidence: Math.max(0, Math.min(100, Math.round(raw.confidence ?? 0))),
        insights: raw.insights,
        recommendations: raw.recommendations,
        categories: raw.categories,
        tags: raw.tags,
        provider: 'openai',
        model: 'server',
        timestamp: new Date().toISOString(),
        processingTime: Date.now() - startTime,
      };

      cacheService.setAIAnalysis(cacheKey, result, 3600000);
      return result;
    } catch (error) {
      logger.error('AI analysis failed', error as Error, {
        contactId: request.contactId,
        analysisTypes: request.analysisTypes,
        processingTime: Date.now() - startTime,
      });
      throw error;
    }
  }

  async analyzeBulk(request: BulkAnalysisRequest): Promise<BulkAnalysisResponse> {
    const startTime = Date.now();

    if (!request.contactIds || request.contactIds.length === 0) {
      throw new Error('Contact IDs are required');
    }
    if (request.contactIds.length > 50) {
      throw new Error('Bulk analysis is limited to 50 contacts at a time');
    }

    const { data: rows, error: loadError } = await supabase
      .from('contacts')
      .select('*')
      .in('id', request.contactIds);
    if (loadError) throw new Error(`Could not load contacts: ${loadError.message}`);

    const byId = new Map<string, Contact>((rows || []).map((r: any) => [r.id, r as Contact]));
    const results: AIAnalysisResponse[] = [];
    const failed: Array<{ contactId: string; error: string }> = [];

    const BATCH = 5;
    for (let i = 0; i < request.contactIds.length; i += BATCH) {
      const slice = request.contactIds.slice(i, i + BATCH);
      const settled = await Promise.allSettled(
        slice.map(async (contactId) => {
          const contact = byId.get(contactId);
          if (!contact) throw new Error('Contact not found');
          return this.analyzeContact({
            contactId,
            contact,
            analysisTypes: request.analysisTypes,
            ...(request.options ? { options: request.options } : {}),
          });
        })
      );
      settled.forEach((r, idx) => {
        if (r.status === 'fulfilled') results.push(r.value);
        else failed.push({ contactId: slice[idx]!, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
      });
    }

    return {
      results,
      failed,
      summary: {
        total: request.contactIds.length,
        successful: results.length,
        failed: failed.length,
        averageScore: results.reduce((sum, r) => sum + (r.score || 0), 0) / (results.length || 1),
        processingTime: Date.now() - startTime,
      },
    };
  }

  async enrichContact(
    contactId: string,
    enrichmentRequest: Partial<ContactEnrichmentData>
  ): Promise<ContactEnrichmentData> {
    const validation = validationService.validateEnrichmentRequest(enrichmentRequest);
    if (!validation.isValid) {
      throw new Error(`Enrichment request validation failed: ${Object.values(validation.errors).flat().join(', ')}`);
    }

    const cacheKey = `enrichment_${JSON.stringify(enrichmentRequest)}`;
    const cached = cacheService.get<ContactEnrichmentData>('enrichment', cacheKey);
    if (cached) return cached;

    try {
      logger.info(`Starting contact enrichment for ${contactId}`);
      const result = await aiEnrichmentService.enrichContact({
        ...(enrichmentRequest.email ? { email: enrichmentRequest.email } : {}),
        ...(enrichmentRequest.firstName ? { firstName: enrichmentRequest.firstName } : {}),
        ...(enrichmentRequest.lastName ? { lastName: enrichmentRequest.lastName } : {}),
        ...(enrichmentRequest.company ? { company: enrichmentRequest.company } : {}),
        ...(enrichmentRequest.title ? { title: enrichmentRequest.title } : {}),
        ...(enrichmentRequest.socialProfiles?.linkedin ? { linkedinUrl: enrichmentRequest.socialProfiles.linkedin } : {}),
      });
      cacheService.set('enrichment', cacheKey, result, 86400000);
      return result;
    } catch (error) {
      logger.error('Contact enrichment failed', error as Error, { contactId });
      throw error;
    }
  }

  /** The AI proxy only needs a signed-in user. */
  async getProviderStatus(): Promise<Array<{ name: string; status: 'available' | 'rate_limited' | 'error'; remaining?: number }>> {
    const { data: { session } } = await supabase.auth.getSession();
    return [{ name: 'openai', status: session?.access_token ? 'available' : 'error' }];
  }

  async clearCache(contactId?: string): Promise<void> {
    if (contactId) {
      cacheService.deleteByTag('ai');
      cacheService.delete('ai_analysis', contactId);
    } else {
      cacheService.deleteByTag('ai');
      cacheService.deleteByTag('enrichment');
    }
    logger.info('AI cache cleared', { contactId });
  }
}

export const aiIntegration = new AIIntegrationService();
