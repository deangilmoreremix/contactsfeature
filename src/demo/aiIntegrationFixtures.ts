// Demo-only fixtures for aiIntegration. Used exclusively for demo/mock contacts.
import type { Contact } from '../types';
import type { AIAnalysisResponse } from '../services/ai-integration.service';

export function getDemoAnalysis(contactId: string, _contact: Contact): AIAnalysisResponse {
  return {
    contactId,
    score: 78,
    confidence: 70,
    insights: [
      'Demo data: shows strong interest in your solutions',
      'Demo data: professional background suggests decision-making authority',
    ],
    recommendations: [
      'Schedule a follow-up call within 48 hours',
      'Share case studies relevant to their industry',
    ],
    categories: ['Qualified Lead', 'Decision Maker'],
    tags: ['follow-up', 'high-potential'],
    provider: 'demo',
    model: 'demo',
    timestamp: new Date().toISOString(),
    processingTime: 0,
  };
}
