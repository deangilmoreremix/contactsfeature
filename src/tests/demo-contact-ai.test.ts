import { describe, it, expect, vi, beforeEach } from 'vitest';

const aiProxyFetch = vi.fn();
vi.mock('../services/aiProxy', () => ({ aiProxyFetch: (...args: unknown[]) => aiProxyFetch(...args) }));

import { aiPredictiveAnalytics } from '../services/ai-predictive-analytics.service';
import { aiGenerateJson, aiGenerateText } from '../utils/aiText';
import type { Contact } from '../types';

const demoContact = {
  id: 'demo-1',
  name: 'Demo Person',
  firstName: 'Demo',
  lastName: 'Person',
  company: 'Demo Company',
  isMockData: true,
  dataSource: 'mock',
  createdBy: 'demo'
} as unknown as Contact;

const reply = (payload: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(payload) }] }
    ]
  })
});

describe('demo contacts use the real AI path', () => {
  beforeEach(() => aiProxyFetch.mockReset());

  it('sends a demo contact to the AI proxy and returns the model output', async () => {
    aiProxyFetch.mockResolvedValue(reply({
      predictions: [{ predictionType: 'conversion', value: 41, confidence: 55, reasoning: ['r'], factors: [], timeframe: '30d' }]
    }));

    const result = await aiPredictiveAnalytics.generatePredictions(demoContact, ['conversion']);

    expect(aiProxyFetch).toHaveBeenCalledTimes(1);
    expect(aiProxyFetch.mock.calls[0][0]).toBe('responses');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ predictionType: 'conversion', value: 41, contactId: 'demo-1' });
  });

  it('surfaces an error instead of fabricating predictions when the AI call fails', async () => {
    aiProxyFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    await expect(aiPredictiveAnalytics.generatePredictions(demoContact)).rejects.toThrow(/failed/i);
  });

  it('rejects an incomplete risk assessment rather than defaulting a score', async () => {
    aiProxyFetch.mockResolvedValue(reply({ riskFactors: [] }));
    await expect(aiPredictiveAnalytics.assessRisk(demoContact)).rejects.toThrow(/incomplete/i);
  });

  it('aiGenerateText / aiGenerateJson throw on empty or invalid output', async () => {
    aiProxyFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ output: [] }) });
    await expect(aiGenerateText('s', 'u')).rejects.toThrow(/no content/i);

    aiProxyFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'not json' }] }] })
    });
    await expect(aiGenerateJson('s', 'u')).rejects.toThrow(/invalid json/i);
  });
});
