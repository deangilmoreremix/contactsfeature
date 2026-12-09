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
  useMockData?: boolean;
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
    options: WebSearchOptions = {}
  ): Promise<WebSearchResult> {
    // Mock data is only used when explicitly requested (demo contacts / VITE_USE_MOCK_DATA)
    const useMockData = import.meta.env['VITE_USE_MOCK_DATA'] === 'true' || options.useMockData === true;

    if (useMockData) {
      logger.info('Using mock data for web search (demo mode)');
      return this.generateMockSearchResults(query, systemPrompt, userPrompt, options);
    }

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

  private generateMockSearchResults(
    query: string,
    _systemPrompt: string,
    _userPrompt: string,
    _options: WebSearchOptions = {}
  ): WebSearchResult {
    const startTime = Date.now();

    // Extract contact information from query for personalized mock data
    const contactMatch = query.match(/([A-Za-z\s]+)\s+at\s+([A-Za-z\s]+)/);
    const contactName = contactMatch?.[1]?.trim() || 'Contact';
    const companyName = contactMatch?.[2]?.trim() || 'Company';

    // Generate realistic mock sources based on the query type
    const mockSources = this.generateMockSources(query, contactName, companyName);

    // Generate mock content based on the query
    const mockContent = this.generateMockContent(query, contactName, companyName, mockSources);

    return {
      content: mockContent,
      citations: mockSources.map((source, index) => ({
        type: 'url_citation' as const,
        startIndex: index * 100,
        endIndex: index * 100 + 10,
        url: source.url,
        title: source.title
      })),
      sources: mockSources,
      searchMetadata: {
        query,
        totalSources: mockSources.length,
        searchTime: Date.now() - startTime,
        modelUsed: 'mock-demo'
      }
    };
  }

  private generateMockSources(query: string, contactName: string, companyName: string): Array<{
    url: string;
    title: string;
    domain: string;
  }> {
    const baseSources = [
      {
        url: `https://www.${companyName.toLowerCase().replace(/\s+/g, '')}.com/about`,
        title: `${companyName} - About Us`,
        domain: `${companyName.toLowerCase().replace(/\s+/g, '')}.com`
      },
      {
        url: `https://linkedin.com/company/${companyName.toLowerCase().replace(/\s+/g, '-')}`,
        title: `${companyName} - LinkedIn Company Page`,
        domain: 'linkedin.com'
      },
      {
        url: `https://www.crunchbase.com/organization/${companyName.toLowerCase().replace(/\s+/g, '-')}`,
        title: `${companyName} - Crunchbase Profile`,
        domain: 'crunchbase.com'
      }
    ];

    // Add industry-specific sources
    if (query.toLowerCase().includes('news') || query.toLowerCase().includes('industry')) {
      baseSources.push({
        url: `https://www.industrynews.com/${companyName.toLowerCase().replace(/\s+/g, '-')}`,
        title: `${companyName} Industry News & Updates`,
        domain: 'industrynews.com'
      });
    }

    // Add social media sources
    if (query.toLowerCase().includes('social') || query.toLowerCase().includes('linkedin')) {
      baseSources.push({
        url: `https://linkedin.com/in/${contactName.toLowerCase().replace(/\s+/g, '')}`,
        title: `${contactName} - LinkedIn Profile`,
        domain: 'linkedin.com'
      });
    }

    return baseSources.slice(0, 5); // Limit to 5 sources
  }

  private generateMockContent(query: string, contactName: string, companyName: string, sources: Array<{url: string, title: string, domain: string}>): string {
    let content = '';

    if (query.toLowerCase().includes('predictive') || query.toLowerCase().includes('future')) {
      content = `Based on current industry trends and company analysis for ${contactName} at ${companyName}, here are the predicted future journey events:

1. **Company Product Launch**: ${companyName} is expected to announce new features in Q2 2025, which could significantly impact their technology roadmap and create new sales opportunities.

2. **Industry Conference Participation**: Given ${companyName}'s position in the market, they are likely to participate in major industry conferences in the coming months, providing networking opportunities.

3. **Budget Planning Cycle**: Most technology companies, including ${companyName}, begin their budget planning process around this time, making Q3 an optimal period for strategic discussions.

4. **Leadership Changes**: Industry analysis suggests potential executive movements that could create new decision-maker contacts within the organization.

5. **Market Expansion**: ${companyName} shows signs of preparing for market expansion, which could lead to increased technology investments and procurement opportunities.

Recommended next steps:
- Schedule a strategic planning discussion within the next 2 weeks
- Prepare customized solutions based on predicted company direction
- Monitor industry news for confirmation of these predictions
- Strengthen relationship with current contacts to position for future opportunities`;
    } else {
      content = `Comprehensive research analysis for ${contactName} at ${companyName}:

${companyName} is a leading technology company that has shown consistent growth in recent quarters. The company specializes in innovative solutions and has been expanding its market presence significantly.

Key findings from the research:
- Strong market position in the technology sector
- Recent funding rounds indicating continued investment
- Strategic partnerships that enhance their competitive advantage
- Leadership team with extensive industry experience

${contactName} serves in a key role at ${companyName} and has been actively involved in strategic initiatives. Their background and current position suggest they have significant influence over technology decisions and vendor selections.

Industry context shows positive trends for ${companyName}'s market segment, with increasing demand for their type of solutions. This creates favorable conditions for strategic partnerships and long-term business relationships.`;
    }

    // Add sources section
    content += '\n\nSources:\n';
    sources.forEach((source, index) => {
      content += `${index + 1}. ${source.url}\n`;
    });

    return content;
  }
}

export const webSearchService = new WebSearchService();