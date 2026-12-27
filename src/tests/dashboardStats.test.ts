import { describe, it, expect } from 'vitest';
import type { Contact } from '../types/contact';
import { computeDashboardStats, computeContactTrend } from '../utils/contactViewHelpers';

const make = (p: Record<string, unknown>): Contact => ({ id: 'x', ...p } as unknown as Contact);

describe('computeDashboardStats', () => {
  it('returns zeros for no contacts', () => {
    const s = computeDashboardStats([]);
    expect(s.total).toBe(0);
    expect(s.avgAIScore).toBeNull();
    expect(s.conversionRate).toBe(0);
    expect(s.hotLeads).toBe(0);
    expect(s.topContacts).toEqual([]);
    expect(s.statusDistribution.every(d => d.value === 0)).toBe(true);
  });

  it('computes counts, average ignoring unscored, and conversion', () => {
    const s = computeDashboardStats([
      make({ id: '1', status: 'customer', aiScore: 80, interestLevel: 'hot', industry: 'SaaS' }),
      make({ id: '2', status: 'lead', aiScore: 60, interestLevel: 'hot', industry: 'SaaS' }),
      make({ id: '3', status: 'pending' }),
      make({ id: '4', status: 'churned', aiScore: 0 })
    ]);
    expect(s.total).toBe(4);
    expect(s.avgAIScore).toBeCloseTo(46.67, 1); // (80+60+0)/3
    expect(s.scoredCount).toBe(3);
    expect(s.hotLeads).toBe(2);
    expect(s.conversionRate).toBe(25);
    expect(s.statusDistribution.find(d => d.id === 'pending')?.value).toBe(1);
    expect(s.industryData[0]).toEqual({ name: 'SaaS', count: 2 });
    expect(s.topContacts.map(c => c.id)).toEqual(['1', '2', '4']);
  });

  it('counts unknown statuses as Other', () => {
    const s = computeDashboardStats([make({ status: undefined })]);
    expect(s.statusDistribution.find(d => d.name === 'Other')?.value).toBe(1);
  });
});

describe('computeContactTrend', () => {
  it('counts contacts existing by each day', () => {
    const now = new Date('2026-01-10T12:00:00');
    const t = computeContactTrend([make({ createdAt: '2026-01-09T10:00:00' })], 3, now);
    expect(t.map(d => d.contacts)).toEqual([0, 1, 1]);
  });
});
