import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isDemoContact, demoActivities, demoOrchestratorResult, demoWebSearch, demoGeneratedContent } from '../demo/demoFixtures';
import { deriveAnalytics } from '../utils/contactAnalytics';

vi.mock('../services/aiResponsesClient', () => ({ aiRespond: vi.fn(async () => { throw new Error('API must not be called for demo contacts'); }) }));

const demo = { id: 'c1', name: 'Jane Demo', company: 'Acme', industry: 'Retail', isMockData: true, dataSource: 'mock' };
const real = { id: 'c2', name: 'Real Person', company: 'Globex', email: 'r@globex.com' };

describe('demo layer', () => {
  it('detects demo vs real contacts', () => {
    expect(isDemoContact(demo)).toBe(true);
    expect(isDemoContact({ ...real, createdBy: 'demo' })).toBe(true);
    expect(isDemoContact(real)).toBe(false);
    expect(isDemoContact(null)).toBe(false);
  });

  it('demo activities populate analytics charts deterministically', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    const a = deriveAnalytics(demoActivities(demo, now), '6m', now);
    const b = deriveAnalytics(demoActivities(demo, now), '6m', now);
    expect(a.hasData).toBe(true);
    expect(a.monthly.length).toBeGreaterThan(3);
    expect(a).toEqual(b);
  });

  it('web search demo returns sources and citations', () => {
    const r = demoWebSearch('Acme news', demo);
    expect(r.sources.length).toBeGreaterThanOrEqual(3);
    expect(r.searchMetadata.modelUsed).toBe('demo');
  });

  it('orchestrator demo results match the shapes the real structured calls return', () => {
    expect(demoOrchestratorResult('contact_scoring', demo)).toMatchObject({ score: expect.any(Number), breakdown: expect.any(Object), nextBestActions: expect.any(Array) });
    expect(demoOrchestratorResult('insights_generation', demo).insights.length).toBeGreaterThan(0);
    expect(demoOrchestratorResult('contact_enrichment', demo)).toHaveProperty('socialProfiles');
  });

  it('generates demo content for every kind', () => {
    for (const k of ['email', 'sms', 'call', 'meeting', 'proposal', 'strategy'] as const) {
      expect(demoGeneratedContent(k, demo).body.length).toBeGreaterThan(10);
    }
  });
});
