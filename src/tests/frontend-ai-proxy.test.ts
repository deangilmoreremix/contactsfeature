import { describe, it, expect, vi, beforeEach } from 'vitest';

const aiRespond = vi.fn();
const aiJson = vi.fn();

vi.mock('../services/aiResponsesClient', () => ({
  aiRespond: (...a: unknown[]) => aiRespond(...a),
  aiJson: (...a: unknown[]) => aiJson(...a),
  AIRequestError: class extends Error {
    constructor(m: string, public status: number) { super(m); }
  },
}));
vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) },
    from: () => ({ select: () => ({ in: async () => ({ data: [], error: null }) }) }),
  },
}));
vi.mock('../services/logger.service', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

beforeEach(() => {
  aiRespond.mockReset();
  aiJson.mockReset();
});

describe('gpt51ResponsesService', () => {
  it('routes through aiRespond with a tier and no model name', async () => {
    aiRespond.mockResolvedValue({ text: 'hi', responseId: 'r1', functionCalls: [], citations: [], model: 'm', status: 'completed' });
    const { gpt51ResponsesService } = await import('../services/gpt51ResponsesService');
    const res = await gpt51ResponsesService.createResponse({ input: 'unique-input-1', reasoning: { effort: 'high' }, model: 'gpt-5.1' });
    expect(res.output_text).toBe('hi');
    const arg = aiRespond.mock.calls[0]![0];
    expect(arg.tier).toBe('thinking');
    expect(arg.model).toBeUndefined();
  });

  it('propagates API errors', async () => {
    aiRespond.mockRejectedValue(new Error('Please sign in'));
    const { gpt51ResponsesService } = await import('../services/gpt51ResponsesService');
    await expect(gpt51ResponsesService.createResponse({ input: 'a completely different prompt' })).rejects.toThrow('Please sign in');
  });
});

describe('aiIntegration', () => {
  const real = { id: 'c1', name: 'Real Person', company: 'Acme', email: 'a@acme.com' } as any;

  it('real contacts call the API and surface errors (no fake fallback)', async () => {
    aiJson.mockRejectedValue(new Error('boom'));
    const { aiIntegration } = await import('../services/ai-integration.service');
    await expect(
      aiIntegration.analyzeContact({ contactId: 'c1', contact: real, analysisTypes: ['scoring'], options: { forceRefresh: true } })
    ).rejects.toThrow('boom');
  });

  it('demo contacts use demo fixtures without calling the API', async () => {
    const { aiIntegration } = await import('../services/ai-integration.service');
    const res = await aiIntegration.analyzeContact({
      contactId: 'd1',
      contact: { ...real, id: 'd1', isMockData: true },
      analysisTypes: ['scoring'],
    });
    expect(res.provider).toBe('demo');
    expect(aiJson).not.toHaveBeenCalled();
  });
});

describe('gpt5ToolsService', () => {
  it('reports failure instead of silently using original content when AI fails', async () => {
    aiJson.mockRejectedValue(new Error('down'));
    const { gpt5ToolsService } = await import('../services/gpt5ToolsService');
    const res = await gpt5ToolsService.prepareEmail({ to: 'x@y.com', subject: 's-unique', body: 'b-unique' });
    expect(res.success).toBe(false);
    expect(res.message).toContain('down');
  });
});

describe('gpt52EnrichmentService', () => {
  it('throws on failure rather than returning placeholder data', async () => {
    aiRespond.mockRejectedValue(new Error('nope'));
    const { gpt52EnrichmentService } = await import('../services/gpt52EnrichmentService');
    await expect(gpt52EnrichmentService.enrichContact({ name: 'A B', company: 'Acme' })).rejects.toThrow('nope');
  });

  it('maps structured output and requests web search', async () => {
    aiRespond.mockResolvedValue({
      json: {
        contact: { firstName: 'A', lastName: 'B', title: null, company: 'Acme', industry: null, city: null, state: null, country: null, linkedin: null, twitter: null, website: null, bio: null },
        company: { name: 'Acme', industry: 'SaaS', size: '11-50', revenue: null, growth: null, keyProducts: [], recentNews: [], competitors: [] },
        insights: { painPoints: [], opportunities: [], decisionFactors: [], timeline: '', budget: '' },
        sdrRecommendations: { approach: 'x', talkingPoints: [], objections: [], nextSteps: [] },
        confidence: 80,
      },
      text: '', citations: [], functionCalls: [], responseId: 'r', model: 'm', status: 'completed',
    });
    const { gpt52EnrichmentService } = await import('../services/gpt52EnrichmentService');
    const out = await gpt52EnrichmentService.enrichContact({ name: 'A B', company: 'Acme' });
    expect(out.metadata.confidence).toBe(80);
    expect(out.contact.title).toBeUndefined();
    expect(aiRespond.mock.calls[0]![0].webSearch).toBeTruthy();
  });
});

describe('conversationalAIService', () => {
  it('runs a function-calling loop through the proxy', async () => {
    aiRespond
      .mockResolvedValueOnce({ text: '', responseId: 'r1', model: 'm', status: 's', citations: [], functionCalls: [] })
      .mockResolvedValueOnce({ text: 'done', responseId: 'r2', model: 'm', status: 's', citations: [], functionCalls: [] });
    const { conversationalAIService } = await import('../services/conversational-ai.service');
    conversationalAIService.startConversation('u1', 's1');
    const reply = await conversationalAIService.sendUserMessage('s1', 'hello');
    expect(reply).toBe('');
    expect(aiRespond.mock.calls[0]![0].functions.length).toBeGreaterThan(0);
    expect(conversationalAIService.getConversationHistory('s1').at(-1)?.role).toBe('assistant');
  });
});
