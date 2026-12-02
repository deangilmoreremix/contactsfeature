/**
 * AI Product Intelligence Service - GPT-5.1 Enhanced
 * Handles web scraping, document analysis, and intelligence generation using GPT-5.1 Responses API
 */

import { AnalysisResults, GeneratedContent, AnalysisInput, AnalysisProgress, AnalysisError } from '../types/productIntelligence';
import { gpt51ResponsesService } from './gpt51ResponsesService';
import { logger } from './logger.service';
import { callNetlify } from '../utils/authedFetch';

/** Decoded-size cap enforced by netlify/functions/product-intelligence.js (Netlify request limit is ~6 MB). */
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export class ProductIntelligenceService {
  private static instance: ProductIntelligenceService;
  private readonly API_BASE_URL = '/api/product-intelligence';
  private readonly DOCUMENT_FUNCTION = 'product-intelligence';

  static getInstance(): ProductIntelligenceService {
    if (!ProductIntelligenceService.instance) {
      ProductIntelligenceService.instance = new ProductIntelligenceService();
    }
    return ProductIntelligenceService.instance;
  }

  /**
   * Analyze web content from URLs using GPT-5.1
   */
  async analyzeWebContent(urls: string[], context?: string): Promise<AnalysisResults> {
    try {
      logger.info('Starting web content analysis with GPT-5.1', { urls, context });

      // Use GPT-5.1 for advanced analysis with high reasoning
      const analysis = await gpt51ResponsesService.analyzeProductIntelligence(urls, [], context);

      const result: AnalysisResults = {
        company: analysis.company,
        product: analysis.product,
        market: analysis.market,
        contacts: analysis.contacts,
        financial: {},
        sources: urls.map(url => ({
          url,
          title: `Analysis of ${url}`,
          domain: new URL(url).hostname,
          type: 'web' as const,
          confidence: 85,
          timestamp: new Date(),
          snippet: `Analyzed content from ${url}`
        })),
        confidence: 90,
        analysisId: `analysis_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        timestamp: new Date()
      };

      logger.info('Web content analysis completed', {
        analysisId: result.analysisId,
        companyFound: !!result.company.name,
        contactsFound: result.contacts.length
      });

      return result;
    } catch (error) {
      logger.error('Web content analysis failed:', error instanceof Error ? error : new Error(String(error)));
      throw new Error('Failed to analyze web content. Please try again.');
    }
  }

  /**
   * Analyze uploaded documents
   */
  async analyzeDocument(file: File, context?: string): Promise<AnalysisResults> {
    if (!this.validateFileType(file)) {
      throw new Error(`Unsupported file type. Supported: ${this.getSupportedFileTypes()}. Export Word/Excel files to PDF or CSV first.`);
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new Error('This file is larger than 4 MB. Upload a smaller file.');
    }
    try {
      const data = await callNetlify<any>(this.DOCUMENT_FUNCTION, {
        action: 'analyze-document',
        fileName: file.name,
        mimeType: file.type,
        data: await fileToBase64(file),
        ...(context ? { context } : {})
      });
      return this.processAnalysisResult(data);
    } catch (error) {
      logger.error('Document analysis failed:', error instanceof Error ? error : new Error(String(error)));
      // Surface the real backend message (unsupported type, size, not deployed, OpenAI error...)
      throw error instanceof Error ? error : new Error('Failed to analyze document. Please try again.');
    }
  }

  /**
   * Generate content based on analysis results using GPT-5.1
   */
  async generateContent(analysisId: string, _context?: string): Promise<GeneratedContent> {
    // Stored analyses are not retrievable client-side; never generate from placeholder data.
    logger.warn('generateContent called without retrievable analysis', { analysisId });
    throw new Error('Content generation requires analysis results that are not available for this analysis ID.');
  }

  /**
   * Get analysis status for long-running operations
   */
  async getAnalysisStatus(analysisId: string): Promise<{ status: 'pending' | 'processing' | 'completed' | 'failed', progress?: number, result?: AnalysisResults }> {
    try {
      const response = await fetch(`${this.API_BASE_URL}/status/${analysisId}`);

      if (!response.ok) {
        throw new Error(`Status check failed: ${response.statusText}`);
      }

      return await response.json();
    } catch (error) {
      console.error('Status check failed:', error);
      return { status: 'failed' };
    }
  }

  /**
   * Process and validate analysis results
   */
  private processAnalysisResult(data: any): AnalysisResults {
    return {
      company: data.company || {
        name: '',
        industry: '',
        size: '',
        location: '',
        description: '',
        socialProfiles: {}
      },
      product: data.product || {
        name: '',
        category: '',
        pricing: { model: 'subscription', ranges: { min: 0, max: 0, currency: 'USD' }, examples: [] },
        features: [],
        targetMarket: '',
        competitiveAdvantages: [],
        useCases: []
      },
      contacts: data.contacts || [],
      market: data.market || {
        size: '',
        growth: '',
        competitors: [],
        trends: [],
        opportunities: [],
        threats: []
      },
      financial: data.financial || {},
      sources: (data.sources || []).map((src: any) => ({ ...src, timestamp: new Date(src.timestamp || Date.now()) })),
      confidence: data.confidence || 0,
      analysisId: data.analysisId || `analysis_${Date.now()}`,
      timestamp: new Date(data.timestamp || Date.now())
    };
  }

  /**
   * Process and validate generated content
   */
  private processGeneratedContent(data: any): GeneratedContent {
    return {
      emails: data.emails || [],
      callScripts: data.callScripts || [],
      smsMessages: data.smsMessages || [],
      discoveryQuestions: data.discoveryQuestions || {
        qualification: [],
        discovery: [],
        technical: [],
        budget: [],
        timeline: [],
        decision: []
      },
      salesPlaybook: data.salesPlaybook || {
        id: '',
        name: '',
        phases: [],
        estimatedDuration: 0,
        successRate: 0,
        targetDealSize: 0
      },
      communicationOptimization: data.communicationOptimization || {
        originalContent: '',
        optimizedContent: '',
        improvements: [],
        score: 0,
        suggestions: []
      },
      dealHealthAnalysis: data.dealHealthAnalysis || {
        overallScore: 0,
        riskLevel: 'low',
        recommendations: [],
        nextSteps: [],
        warningSigns: [],
        positiveIndicators: []
      }
    };
  }

  /**
   * Validate file type for document analysis
   */
  validateFileType(file: File): boolean {
    // Must match what netlify/functions/product-intelligence.js can read (no Word/Excel).
    const allowedTypes = [
      'application/pdf',
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif',
      'text/plain',
      'text/csv',
      'text/markdown'
    ];

    return allowedTypes.includes(file.type) || file.name.match(/\.(pdf|png|jpe?g|webp|gif|txt|csv|md)$/i) !== null;
  }

  /**
   * Validate URL format
   */
  validateUrl(url: string): boolean {
    try {
      new URL(url);
      return url.startsWith('http://') || url.startsWith('https://');
    } catch {
      return false;
    }
  }

  /**
   * Get supported file types for display
   */
  getSupportedFileTypes(): string {
    return 'PDF, PNG, JPG, WEBP, GIF, TXT, CSV, MD (max 4 MB)';
  }
}

// Export singleton instance
export const productIntelligenceService = ProductIntelligenceService.getInstance();