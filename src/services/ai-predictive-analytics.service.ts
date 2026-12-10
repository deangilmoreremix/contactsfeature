/**
 * AI Predictive Analytics Service
 * Advanced predictive modeling and forecasting for contacts and deals
 */

import { logger } from './logger.service';
import { Contact } from '../types';
import { aiProxyFetch } from './aiProxy';

export interface PredictiveModel {
  id: string;
  name: string;
  type: 'conversion' | 'response_time' | 'deal_size' | 'churn_risk' | 'engagement';
  provider: string;
  model: string;
}

export interface Prediction {
  id: string;
  contactId: string;
  modelId: string;
  predictionType: PredictiveModel['type'];
  value: number; // The predicted value (percentage, amount, etc.)
  confidence: number;
  reasoning: string[];
  factors: Array<{
    factor: string;
    impact: number; // -1 to 1
    weight: number; // 0 to 1
  }>;
  timeframe: string;
  createdAt: string;
  validUntil: string;
}

export interface TrendAnalysis {
  contactId: string;
  trends: Array<{
    metric: string;
    direction: 'increasing' | 'decreasing' | 'stable';
    strength: number; // 0 to 1
    significance: 'high' | 'medium' | 'low';
    dataPoints: number;
    timeframe: string;
  }>;
  seasonality: {
    detected: boolean;
    pattern?: string;
    confidence: number;
  };
  anomalies: Array<{
    date: string;
    metric: string;
    expectedValue: number;
    actualValue: number;
    deviation: number;
  }>;
  forecast: Array<{
    date: string;
    metric: string;
    predictedValue: number;
    confidence: number;
  }>;
}

export interface RiskAssessment {
  contactId: string;
  overallRisk: 'low' | 'medium' | 'high' | 'critical';
  riskScore: number; // 0-100
  riskFactors: Array<{
    factor: string;
    impact: 'low' | 'medium' | 'high';
    probability: number;
    description: string;
    mitigation: string[];
  }>;
  opportunities: Array<{
    opportunity: string;
    potential: 'low' | 'medium' | 'high';
    probability: number;
    description: string;
    actions: string[];
  }>;
  recommendations: string[];
  nextReviewDate: string;
}

const PREDICTION_TYPES: PredictiveModel['type'][] = ['conversion', 'response_time', 'deal_size', 'churn_risk', 'engagement'];
const MODEL = 'gpt-5.2';

/**
 * Predictions, trends and risk are produced by the real model (via the authenticated ai-proxy)
 * from the contact's actual data. Nothing here is simulated: if the AI call fails, the error
 * propagates, and when the data is too thin the model is told to say so instead of guessing.
 */
class AIPredictiveAnalyticsService {
  private predictions: Map<string, Prediction[]> = new Map();

  private contactFacts(contact: Contact): Record<string, unknown> {
    const c = contact as unknown as Record<string, unknown>;
    const keys = ['name', 'firstName', 'lastName', 'title', 'company', 'industry', 'status', 'interestLevel', 'sources', 'tags', 'notes', 'lastConnected', 'aiScore', 'createdAt'];
    const facts: Record<string, unknown> = {};
    for (const k of keys) {
      if (c[k] !== undefined && c[k] !== null && c[k] !== '') facts[k] = c[k];
    }
    return facts;
  }

  private async askJson<T>(system: string, payload: Record<string, unknown>, schemaHint: string): Promise<T> {
    const response = await aiProxyFetch('responses', {
      model: MODEL,
      input: [
        { role: 'system', content: `${system}\nUse only the data provided. Never invent history or figures; when the data is insufficient, return empty arrays and say so in the notes field. Respond with valid JSON only, shaped like: ${schemaHint}` },
        { role: 'user', content: JSON.stringify(payload) }
      ],
      text: { format: { type: 'json_object' } },
      max_output_tokens: 2000
    });
    if (!response.ok) {
      throw new Error(`Predictive analysis failed (${response.status})`);
    }
    const data = await response.json();
    const text: string | undefined = (data.output ?? [])
      .filter((item: { type?: string }) => item.type === 'message')
      .flatMap((item: { content?: Array<{ type?: string; text?: string }> }) => item.content ?? [])
      .filter((part: { type?: string }) => part.type === 'output_text')
      .map((part: { text?: string }) => part.text ?? '')
      .join('');
    if (!text) throw new Error('Predictive analysis returned no content');
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error('Predictive analysis returned invalid JSON');
    }
  }

  async generatePredictions(
    contact: Contact,
    predictionTypes: PredictiveModel['type'][] = ['conversion', 'response_time', 'engagement']
  ): Promise<Prediction[]> {
    logger.info('Generating predictions for contact', { contactId: contact.id, types: predictionTypes });

    const result = await this.askJson<{ predictions: Array<Omit<Prediction, 'id' | 'contactId' | 'modelId' | 'createdAt' | 'validUntil'>> }>(
      'You are a sales analytics assistant. For each requested prediction type give a value (conversion/engagement/churn_risk as a 0-100 percentage, response_time in hours, deal_size in USD), a confidence 0-100, short reasoning strings, and factors with impact (-1..1) and weight (0..1) that are grounded in the contact data.',
      { contact: this.contactFacts(contact), predictionTypes },
      '{"predictions":[{"predictionType":"conversion","value":0,"confidence":0,"reasoning":["..."],"factors":[{"factor":"...","impact":0,"weight":0}],"timeframe":"..."}]}'
    );

    const now = Date.now();
    const predictions: Prediction[] = (result.predictions ?? [])
      .filter(p => PREDICTION_TYPES.includes(p.predictionType) && Number.isFinite(p.value))
      .map((p, i) => ({
        ...p,
        id: `pred_${now}_${i}`,
        contactId: contact.id,
        modelId: `openai-${MODEL}`,
        reasoning: p.reasoning ?? [],
        factors: p.factors ?? [],
        createdAt: new Date(now).toISOString(),
        validUntil: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString()
      }));

    this.predictions.set(contact.id, predictions);
    return predictions;
  }

  async analyzeTrends(
    contact: Contact,
    timeframe: '30d' | '90d' | '6m' | '1y' = '90d',
    metrics: string[] = ['engagement', 'response_time', 'interaction_frequency']
  ): Promise<TrendAnalysis> {
    logger.info('Analyzing trends for contact', { contactId: contact.id, timeframe, metrics });

    const result = await this.askJson<Partial<TrendAnalysis>>(
      'You are a sales analytics assistant. Describe qualitative trends for the requested metrics over the timeframe, only where the contact data supports a direction. dataPoints must be the number of real data points you relied on (0 if none).',
      { contact: this.contactFacts(contact), timeframe, metrics },
      '{"trends":[{"metric":"...","direction":"increasing|decreasing|stable","strength":0,"significance":"high|medium|low","dataPoints":0,"timeframe":"..."}],"seasonality":{"detected":false,"confidence":0},"anomalies":[],"forecast":[]}'
    );

    return {
      contactId: contact.id,
      trends: result.trends ?? [],
      seasonality: result.seasonality ?? { detected: false, confidence: 0 },
      anomalies: result.anomalies ?? [],
      forecast: result.forecast ?? []
    };
  }

  async assessRisk(
    contact: Contact,
    context?: { dealValue?: number; competitorActivity?: boolean; economicFactors?: string[] }
  ): Promise<RiskAssessment> {
    logger.info('Assessing risk for contact', { contactId: contact.id });

    const result = await this.askJson<Partial<RiskAssessment>>(
      'You are a sales risk analyst. Identify risk factors and opportunities grounded in the contact data and context, give a 0-100 riskScore, an overallRisk of low|medium|high|critical consistent with it, and concrete recommendations.',
      { contact: this.contactFacts(contact), context: context ?? {} },
      '{"overallRisk":"low","riskScore":0,"riskFactors":[{"factor":"...","impact":"low|medium|high","probability":0,"description":"...","mitigation":["..."]}],"opportunities":[{"opportunity":"...","potential":"low|medium|high","probability":0,"description":"...","actions":["..."]}],"recommendations":["..."]}'
    );

    if (!Number.isFinite(result.riskScore) || !result.overallRisk) {
      throw new Error('Risk assessment returned an incomplete result');
    }

    return {
      contactId: contact.id,
      overallRisk: result.overallRisk,
      riskScore: result.riskScore as number,
      riskFactors: result.riskFactors ?? [],
      opportunities: result.opportunities ?? [],
      recommendations: result.recommendations ?? [],
      nextReviewDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    };
  }

  getPredictionsForContact(contactId: string): Prediction[] {
    return this.predictions.get(contactId) || [];
  }

  getAvailableModels(): PredictiveModel[] {
    return PREDICTION_TYPES.map(type => ({
      id: `openai-${MODEL}-${type}`,
      name: `${type} (${MODEL})`,
      type,
      provider: 'openai',
      model: MODEL
    }));
  }

  getModelPerformance(): Record<string, unknown> {
    return {
      provider: 'openai',
      model: MODEL,
      predictionsGenerated: Array.from(this.predictions.values()).reduce((n, list) => n + list.length, 0)
    };
  }
}

export const aiPredictiveAnalytics = new AIPredictiveAnalyticsService();
