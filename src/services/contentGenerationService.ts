/**
 * Content Generation Service
 * Generates sales content from a product intelligence analysis through the
 * authenticated `content-generation` Netlify function (GPT-5.2).
 * Any failure throws; no fallback or placeholder content is ever returned.
 */

import {
  AnalysisResults,
  GeneratedContent,
  EmailContent,
  CallScript,
  SMSContent,
  QuestionSet,
  PlaybookData,
  OptimizedContent,
  HealthAnalysis
} from '../types/productIntelligence';
import { authedFetch } from '../utils/authedFetch';

const FUNCTION_URL = '/.netlify/functions/content-generation';

export interface ContentContext {
  contactName?: string;
  contactTitle?: string;
  contactCompany?: string;
  userName?: string;
  userRole?: string;
  userCompany?: string;
}

export class ContentGenerationService {
  private static instance: ContentGenerationService;

  static getInstance(): ContentGenerationService {
    if (!ContentGenerationService.instance) {
      ContentGenerationService.instance = new ContentGenerationService();
    }
    return ContentGenerationService.instance;
  }

  private async call<T>(action: string, payload: Record<string, unknown>): Promise<T> {
    const response = await authedFetch(FUNCTION_URL, {
      method: 'POST',
      body: JSON.stringify({ action, ...payload })
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
          ? data.error
          : `Content generation failed (${response.status})`;
      throw new Error(message);
    }
    if (!data || typeof data !== 'object') throw new Error('Content generation returned an empty response');
    return data as T;
  }

  private async field<T, K extends string>(action: string, key: K, payload: Record<string, unknown>): Promise<T> {
    const data = await this.call<Record<K, T | undefined>>(action, payload);
    const value = data[key];
    if (value === undefined || value === null) throw new Error('Content generation returned an incomplete response');
    return value;
  }

  /**
   * Generate comprehensive content based on analysis results
   */
  async generateAllContent(analysis: AnalysisResults, context?: ContentContext): Promise<GeneratedContent> {
    return this.call<GeneratedContent>('generate-all', { analysis, context });
  }

  async generateEmails(analysis: AnalysisResults, context?: ContentContext): Promise<EmailContent[]> {
    return this.field<EmailContent[], 'emails'>('generate-emails', 'emails', { analysis, context });
  }

  async generateCallScripts(analysis: AnalysisResults, context?: ContentContext): Promise<CallScript[]> {
    return this.field<CallScript[], 'callScripts'>('generate-call-scripts', 'callScripts', { analysis, context });
  }

  async generateSMSMessages(analysis: AnalysisResults, context?: ContentContext): Promise<SMSContent[]> {
    return this.field<SMSContent[], 'smsMessages'>('generate-sms', 'smsMessages', { analysis, context });
  }

  async generateDiscoveryQuestions(analysis: AnalysisResults, context?: ContentContext): Promise<QuestionSet> {
    return this.field<QuestionSet, 'discoveryQuestions'>('generate-questions', 'discoveryQuestions', { analysis, context });
  }

  async generateSalesPlaybook(analysis: AnalysisResults, context?: ContentContext): Promise<PlaybookData> {
    return this.field<PlaybookData, 'salesPlaybook'>('generate-playbook', 'salesPlaybook', { analysis, context });
  }

  async optimizeCommunication(content: string, analysis: AnalysisResults, context?: ContentContext): Promise<OptimizedContent> {
    return this.field<OptimizedContent, 'communicationOptimization'>('optimize-communication', 'communicationOptimization', { content, analysis, context });
  }

  /**
   * Analyze deal health. `dealContext` (real deal data) is required.
   */
  async analyzeDealHealth(analysis: AnalysisResults, dealContext: Record<string, unknown>): Promise<HealthAnalysis> {
    return this.field<HealthAnalysis, 'dealHealthAnalysis'>('analyze-deal-health', 'dealHealthAnalysis', { analysis, dealContext });
  }
}

// Export singleton instance
export const contentGenerationService = ContentGenerationService.getInstance();
