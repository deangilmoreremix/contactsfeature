/**
 * Web Search Service
 * Unified service for OpenAI GPT-5 web search tool integration
 * Provides web search capabilities with citation handling and source tracking
 * Features intelligent model fallback and advanced search parameters
 */

import { logger } from './logger.service';
import { aiProxyFetch } from './aiProxy';

export interface WebSearchOptions {
  searchContextSize?: 'low' | 'medium' | 'high';
  userLocation?: {
    type: 'approximate';
    country: string;
    city?: string;
    region?: string;
    timezone?: string;
  };
  allowedDomains?: string[];
  includeSources?: boolean;
}

export interface WebSearchResult {
  content: string;
  citations: Array<{
    type: 'url_citation';
    startIndex: number;
    endIndex: number;
    url: string;
    title: string;
  }>;
  sources: Array<{
    url: string;
    title: string;
    domain: string;
  }>;
  searchMetadata: {
    query: string;
    totalSources: number;
    searchTime: number;
    modelUsed: string;
  };
}

export interface WebSearchCall {
  id: string;
  type: 'web_search_call';
  status: 'completed' | 'failed';
  action: {
    type: 'search' | 'open_page' | 'find_in_page';
    query?: string;
    domains?: string[];
    sources?: Array<{
      url: string;
      title: string;
      domain: string;
    }>;
  };
}

class WebSearchService {

  async searchWithAI(
    query: string,
    systemPrompt: string,
    userPrompt: string,
    _options: WebSearchOptions = {}
  ): Promise<WebSearchResult> {
    const startTime = Date.now();

    try {
      logger.info('Running web search via Responses API (web_search tool)', { query });

      const response = await aiProxyFetch('responses', {
        model: 'gpt-5.2',
        instructions: `${systemPrompt}

Use web search to find current, verifiable information. Cite the sources you rely on.`,
        input: userPrompt,
        tools: [{ type: 'web_search' }],
        max_output_tokens: 2500
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(`AI web search failed: ${errorData.error?.message || response.statusText}`);
      }

      const data = await response.json();

      // output[] contains web_search_call items and the final message; scan for the message
      const messages = (data.output || []).filter((item: any) => item.type === 'message');
      const parts = messages.flatMap((m: any) => m.content || []).filter((c: any) => c.type === 'output_text');
      const content: string = parts.map((c: any) => c.text).join('') || data.output_text || '';

      if (!content) {
        throw new Error('No content received from AI web search');
      }

      // Real citations come from url_citation annotations produced by the search tool
      const citations: WebSearchResult['citations'] = [];
      const sourceMap = new Map<string, WebSearchResult['sources'][number]>();
      let offset = 0;
      for (const part of parts) {
        for (const ann of part.annotations || []) {
          if (ann.type !== 'url_citation' || !ann.url) continue;
          let domain = '';
          try {
            domain = new URL(ann.url).hostname.replace(/^www\./, '');
          } catch {
            domain = ann.url;
          }
          citations.push({
            type: 'url_citation',
            startIndex: offset + (ann.start_index ?? 0),
            endIndex: offset + (ann.end_index ?? 0),
            url: ann.url,
            title: ann.title || domain
          });
          if (!sourceMap.has(ann.url)) {
            sourceMap.set(ann.url, { url: ann.url, title: ann.title || domain, domain });
          }
        }
        offset += (part.text || '').length;
      }
      const sources = Array.from(sourceMap.values());

      const searchTime = Date.now() - startTime;

      logger.info('Web search completed successfully', {
        query,
        searchTime,
        citationCount: citations.length,
        sourceCount: sources.length
      });

      return {
        content,
        citations,
        sources,
        searchMetadata: {
          query,
          totalSources: sources.length,
          searchTime,
          modelUsed: data.model || 'gpt-5.2'
        }
      };
    } catch (error) {
      // Do not fabricate sources: surface the failure to the caller
      logger.error('Web search failed', error as Error);
      throw error;
    }
  }
}

export const webSearchService = new WebSearchService();