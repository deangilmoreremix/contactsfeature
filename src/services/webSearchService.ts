/**
 * Web Search Service
 * Runs OpenAI Responses API requests with the built-in `web_search` tool, via the
 * authenticated server proxy (netlify/functions/ai-respond.js). Citations come from the
 * model's real `url_citation` annotations. Failures throw: no fabricated results.
 */

import { aiRespond } from './aiResponsesClient';
import { logger } from './logger.service';
import { isDemoContact, demoWebSearch, demoDelay, type DemoContactLike } from '../demo/demoFixtures';
import type { SmartCRMTask } from '../config/ai';

export interface WebSearchOptions {
  searchContextSize?: 'low' | 'medium' | 'high';
  userLocation?: {
    type?: 'approximate';
    country?: string;
    city?: string;
    region?: string;
    timezone?: string;
  };
  allowedDomains?: string[];
  includeSources?: boolean;
  task?: SmartCRMTask;
  maxOutputTokens?: number;
  /**
   * Pass the contact being researched. Demo/sample contacts get demo research (works offline);
   * real contacts always use live web search and throw on failure.
   */
  demoContact?: DemoContactLike;
}

export interface WebSearchCitation {
  type: 'url_citation';
  startIndex: number;
  endIndex: number;
  url: string;
  title: string;
}

export interface WebSearchSource {
  url: string;
  title: string;
  domain: string;
}

export interface WebSearchResult {
  content: string;
  citations: WebSearchCitation[];
  sources: WebSearchSource[];
  searchMetadata: {
    query: string;
    totalSources: number;
    searchTime: number;
    modelUsed: string;
  };
}

const domainOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

class WebSearchService {
  /**
   * Research a topic with live web search.
   * `query` is included in the prompt so the model knows what to search for.
   * Throws AIRequestError on failure.
   */
  async searchWithAI(
    query: string,
    systemPrompt: string,
    userPrompt: string,
    options: WebSearchOptions = {}
  ): Promise<WebSearchResult> {
    const startTime = Date.now();

    if (options.demoContact && isDemoContact(options.demoContact)) {
      await demoDelay(800);
      return demoWebSearch(query, options.demoContact);
    }

    const result = await aiRespond({
      task: options.task ?? 'research',
      instructions: systemPrompt,
      input: `${userPrompt}\n\nSearch the web for: ${query}\nBase your answer on what you find and only state facts you can support with a source.`,
      webSearch: {
        searchContextSize: options.searchContextSize ?? 'medium',
        ...(options.allowedDomains?.length ? { allowedDomains: options.allowedDomains } : {}),
        ...(options.userLocation ? { userLocation: options.userLocation } : {}),
      },
      maxOutputTokens: options.maxOutputTokens ?? 8000,
    });

    const citations: WebSearchCitation[] = result.citations.map((c) => ({
      type: 'url_citation',
      startIndex: c.startIndex ?? 0,
      endIndex: c.endIndex ?? 0,
      url: c.url,
      title: c.title,
    }));

    const seen = new Set<string>();
    const sources: WebSearchSource[] = [];
    for (const c of citations) {
      if (seen.has(c.url)) continue;
      seen.add(c.url);
      sources.push({ url: c.url, title: c.title, domain: domainOf(c.url) });
    }

    logger.info('Web search completed', { query, citations: citations.length, sources: sources.length });

    return {
      content: result.text,
      citations,
      sources,
      searchMetadata: {
        query,
        totalSources: sources.length,
        searchTime: Date.now() - startTime,
        modelUsed: result.model,
      },
    };
  }

  /** Insert [n] markers after each citation and list the links. */
  formatCitationsForDisplay(
    content: string,
    citations: WebSearchResult['citations']
  ): {
    formattedContent: string;
    citationLinks: Array<{ index: number; url: string; title: string }>;
  } {
    // Number citations in document order, inserting from the end so indices stay valid.
    const ordered = citations
      .map((c, i) => ({ c, number: i + 1 }))
      .sort((a, b) => a.c.startIndex - b.c.startIndex)
      .map((entry, i) => ({ ...entry, number: i + 1 }));

    let formattedContent = content;
    for (const { c, number } of [...ordered].reverse()) {
      formattedContent =
        formattedContent.slice(0, c.endIndex) + `[${number}]` + formattedContent.slice(c.endIndex);
    }

    return {
      formattedContent,
      citationLinks: ordered.map(({ c, number }) => ({ index: number, url: c.url, title: c.title })),
    };
  }

  createIndustrySearchOptions(industry: string): WebSearchOptions {
    const allowedDomains = this.getIndustryDomains(industry);
    return {
      searchContextSize: 'high',
      ...(allowedDomains.length ? { allowedDomains } : {}),
      includeSources: true,
      userLocation: { type: 'approximate', country: 'US' },
    };
  }

  private getIndustryDomains(industry: string): string[] {
    const industryDomainMap: Record<string, string[]> = {
      technology: ['techcrunch.com', 'venturebeat.com', 'wired.com', 'arstechnica.com'],
      healthcare: ['medscape.com', 'healthcarefinancenews.com', 'modernhealthcare.com'],
      finance: ['bloomberg.com', 'reuters.com', 'wsj.com', 'ft.com'],
      retail: ['retaildive.com', 'chainstoreage.com', 'stores.org'],
      manufacturing: ['industryweek.com', 'manufacturing.net', 'automationworld.com'],
      'real estate': ['realtor.com', 'wsj.com', 'bloomberg.com'],
      education: ['edweek.org', 'higheredjobs.com', 'universitybusiness.com'],
      energy: ['energyintel.com', 'platts.com', 'rigzone.com'],
      automotive: ['autonews.com', 'wardsauto.com', 'saemobilus.org'],
      pharmaceuticals: ['pharmalive.com', 'fiercepharma.com', 'biopharmadive.com'],
    };
    return industryDomainMap[industry.toLowerCase()] || [];
  }
}

export const webSearchService = new WebSearchService();
