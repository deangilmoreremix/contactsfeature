/**
 * Product Intelligence Service
 * Web and document analysis via the authenticated `product-intelligence` Netlify
 * function (GPT-5.2 with web search). Failures throw; no placeholder results are returned.
 */

import { AnalysisResults } from '../types/productIntelligence';
import { authedFetch } from '../utils/authedFetch';

const FUNCTION_URL = '/.netlify/functions/product-intelligence';
const MAX_DOCUMENT_CHARS = 60000;
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|json)$/i;
const TEXT_MIME_TYPES = ['text/plain', 'text/markdown', 'text/csv', 'application/json'];

interface RawAnalysisSource {
  type: 'web' | 'document' | 'social' | 'news';
  url?: string;
  title: string;
  confidence: number;
  snippet: string;
  timestamp: string;
}

type RawAnalysis = Omit<AnalysisResults, 'timestamp' | 'sources'> & {
  timestamp: string;
  sources: RawAnalysisSource[];
};

export class ProductIntelligenceService {
  private static instance: ProductIntelligenceService;

  static getInstance(): ProductIntelligenceService {
    if (!ProductIntelligenceService.instance) {
      ProductIntelligenceService.instance = new ProductIntelligenceService();
    }
    return ProductIntelligenceService.instance;
  }

  private async post(body: Record<string, unknown>): Promise<RawAnalysis> {
    const response = await authedFetch(FUNCTION_URL, { method: 'POST', body: JSON.stringify(body) });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
          ? data.error
          : `Analysis failed (${response.status})`;
      throw new Error(message);
    }
    return data as RawAnalysis;
  }

  private toResults(raw: RawAnalysis): AnalysisResults {
    return {
      ...raw,
      timestamp: new Date(raw.timestamp),
      sources: raw.sources.map((s) => {
        const { timestamp, ...rest } = s;
        return { ...rest, timestamp: new Date(timestamp) };
      }),
    };
  }

  /**
   * Analyze web content from URLs (server-side GPT-5.2 web search, cited sources).
   */
  async analyzeWebContent(urls: string[], context?: string): Promise<AnalysisResults> {
    const invalid = urls.find((u) => !this.validateUrl(u));
    if (invalid) throw new Error(`Invalid URL: ${invalid}`);
    return this.toResults(await this.post({ action: 'analyze-web', urls, context }));
  }

  /**
   * Analyze an uploaded text document. The text is read in the browser and capped.
   */
  async analyzeDocument(file: File, context?: string): Promise<AnalysisResults> {
    if (!this.validateFileType(file)) {
      throw new Error(`Unsupported file type. Supported types: ${this.getSupportedFileTypes()}`);
    }
    const text = (await file.text()).slice(0, MAX_DOCUMENT_CHARS);
    if (!text.trim()) throw new Error('The document is empty');
    return this.toResults(await this.post({ action: 'analyze-document', fileName: file.name, text, context }));
  }

  /**
   * Only text-based files can be read client-side.
   */
  validateFileType(file: File): boolean {
    return TEXT_MIME_TYPES.includes(file.type) || TEXT_EXTENSIONS.test(file.name);
  }

  /**
   * Validate URL format
   */
  validateUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * Get supported file types for display
   */
  getSupportedFileTypes(): string {
    return 'TXT, MD, CSV, JSON';
  }
}

// Export singleton instance
export const productIntelligenceService = ProductIntelligenceService.getInstance();
