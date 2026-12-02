/**
 * GPT-5.1 Responses API Service
 * Advanced AI service using OpenAI's latest Responses API with GPT-5.1
 * Supports reasoning controls, verbosity, custom tools, and new tool types
 */

import { logger } from './logger.service';
import { aiCache } from '../utils/cache';
import { aiRespond, type AIFunctionTool } from './aiResponsesClient';
import type { ModelTier } from '../config/ai';

export interface GPT51Request {
  /** @deprecated Ignored. Model tiers are chosen server-side from reasoning effort. */
  model?: string;
  input: string;
  reasoning?: {
    effort: 'none' | 'low' | 'medium' | 'high';
  };
  text?: {
    verbosity: 'low' | 'medium' | 'high';
  };
  max_output_tokens?: number;
  tools?: Tool[];
  tool_choice?: ToolChoice;
  previous_response_id?: string | undefined;
  instructions?: string;
  /** Enable server-side web search for this request. */
  webSearch?: boolean;
}

export interface Tool {
  type: 'function';
  name?: string;
  description?: string;
  parameters?: any;
}

export interface ToolChoice {
  type: 'allowed_tools';
  mode: 'auto' | 'required';
  tools: Array<{ type: string; name: string }>;
}

export interface GPT51Response {
  id: string;
  output_text: string;
  reasoning?: string;
  tool_calls?: ToolCall[];
  usage?: {
    input_tokens: number;
    output_tokens: number;
    reasoning_tokens?: number;
  };
}

export interface ToolCall {
  id: string;
  type: string;
  name?: string;
  arguments?: any;
  preamble?: string;
}

function tierFor(effort?: string): ModelTier {
  switch (effort) {
    case 'high': return 'thinking';
    case 'medium': return 'default';
    default: return 'fast';
  }
}

export class GPT51ResponsesService {
  private static instance: GPT51ResponsesService;

  static getInstance(): GPT51ResponsesService {
    if (!GPT51ResponsesService.instance) {
      GPT51ResponsesService.instance = new GPT51ResponsesService();
    }
    return GPT51ResponsesService.instance;
  }

  /**
   * Create a response through the authenticated server-side Responses API proxy.
   * Errors (including AIRequestError) propagate to the caller.
   */
  async createResponse(request: GPT51Request): Promise<GPT51Response> {
    const cacheKey = aiCache.getGPT51CacheKey(request);
    const cachedResponse = aiCache.get(cacheKey);
    if (cachedResponse) {
      logger.info('Returning cached AI response');
      return cachedResponse;
    }

    const functions: AIFunctionTool[] | undefined = request.tools
      ?.filter(t => t.type === 'function' && t.name)
      .map(t => ({
        name: t.name as string,
        description: t.description || '',
        parameters: (t.parameters as Record<string, unknown>) || { type: 'object', properties: {}, additionalProperties: false },
      }));

    const result = await aiRespond({
      tier: tierFor(request.reasoning?.effort),
      input: request.input,
      ...(request.instructions ? { instructions: request.instructions } : {}),
      ...(request.max_output_tokens ? { maxOutputTokens: request.max_output_tokens } : {}),
      ...(request.previous_response_id ? { previousResponseId: request.previous_response_id } : {}),
      ...(functions?.length ? { functions } : {}),
      ...(request.webSearch ? { webSearch: true } : {}),
    });

    const response: GPT51Response = {
      id: result.responseId,
      output_text: result.text,
      tool_calls: result.functionCalls.map(c => ({
        id: c.callId,
        type: 'function',
        name: c.name,
        arguments: c.arguments,
      })),
    };

    aiCache.set(cacheKey, response);
    logger.info('AI response created', {
      responseId: response.id,
      outputLength: response.output_text?.length || 0,
      toolCalls: response.tool_calls?.length || 0,
    });
    return response;
  }

  /**
   * Analyze product intelligence with GPT-5.1
   */
  async analyzeProductIntelligence(
    urls: string[],
    documents: string[],
    context?: string
  ): Promise<{
    company: any;
    product: any;
    market: any;
    contacts: any[];
    recommendations: string[];
  }> {
    const input = `
Analyze the following company/product information and provide structured intelligence:

URLs to analyze: ${urls.join(', ')}
${documents.length > 0 ? `Documents: ${documents.join(', ')}` : ''}
${context ? `Additional context: ${context}` : ''}

Please provide:
1. Company overview (name, industry, size, location, description)
2. Product analysis (name, category, features, pricing, target market)
3. Market intelligence (size, growth, competitors, opportunities, threats)
4. Key contacts found (with roles and confidence levels)
5. Strategic recommendations for sales engagement

Format your response as a structured JSON object.
    `;

    const response = await this.createResponse({
      input,
      reasoning: { effort: 'high' },
      text: { verbosity: 'high' },
      max_output_tokens: 4000,
      webSearch: true
    });

    const match = response.output_text.match(/\{[\s\S]*\}/);
    let parsed: any;
    try {
      parsed = JSON.parse(match ? match[0] : response.output_text);
    } catch {
      throw new Error('AI returned an unreadable analysis. Please try again.');
    }
    return {
      company: parsed.company || {},
      product: parsed.product || {},
      market: parsed.market || {},
      contacts: parsed.contacts || [],
      recommendations: parsed.recommendations || []
    };
  }

  /**
   * Generate content with advanced reasoning
   */
  async generateContent(
    analysis: any,
    contentType: 'email' | 'call_script' | 'sales_playbook' | 'proposal',
    context?: string
  ): Promise<string> {
    const input = `
Based on this analysis: ${JSON.stringify(analysis)}

Generate a ${contentType} for sales engagement.
${context ? `Additional context: ${context}` : ''}

Use high reasoning effort to create compelling, personalized content.
    `;

    const response = await this.createResponse({
      input,
      reasoning: { effort: 'high' },
      text: { verbosity: 'high' },
      max_output_tokens: 2000
    });

    return response.output_text;
  }

  /**
   * Get available models
   */
  getAvailableModels(): string[] {
    return ['default', 'thinking', 'fast', 'pro'];
  }

  /** The proxy only needs a signed-in user; there is no browser key to validate. */
  isConfigured(): boolean {
    return true;
  }
}

export const gpt51ResponsesService = GPT51ResponsesService.getInstance();
