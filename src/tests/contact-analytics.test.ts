import { describe, it, expect } from 'vitest';
import { deriveAnalytics, channelOf, formatChange } from '../utils/contactAnalytics';

const NOW = new Date('2026-06-15T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

describe('contact analytics derivation', () => {
  it('maps activity types to channels', () => {
    expect(channelOf('email_sent')).toBe('email');
    expect(channelOf('call_completed')).toBe('call');
    expect(channelOf('sms_sent')).toBe('sms');
    expect(channelOf('meeting_scheduled')).toBe('meeting');
    expect(channelOf('contact_updated')).toBe('other');
  });

  it('counts only communication interactions in range and compares with the previous period', () => {
    const d = deriveAnalytics([
      { activity_type: 'email_sent', created_at: daysAgo(3) },
      { activity_type: 'email_sent', created_at: daysAgo(10) },
      { activity_type: 'call_completed', created_at: daysAgo(20) },
      { activity_type: 'contact_updated', created_at: daysAgo(2) },   // record edit: not an interaction
      { activity_type: 'field_updated', created_at: daysAgo(1) },
      { activity_type: 'email_sent', created_at: daysAgo(45) },       // previous 30d window
      { activity_type: 'email_sent', created_at: daysAgo(400) },      // outside both
    ], '1m', NOW);
    expect(d.interactions).toBe(3);
    expect(d.previousInteractions).toBe(1);
    expect(d.byChannel.email).toBe(2);
    expect(d.byChannel.call).toBe(1);
    expect(d.lastInteractionDaysAgo).toBe(3);
    expect(d.channels.reduce((s, c) => s + c.percent, 0)).toBeGreaterThanOrEqual(99);
  });

  it('returns an honest empty state with no data (no sample numbers)', () => {
    const d = deriveAnalytics([], '6m', NOW);
    expect(d.hasData).toBe(false);
    expect(d.interactions).toBe(0);
    expect(d.monthly).toEqual([]);
    expect(d.lastInteractionDaysAgo).toBeNull();
  });

  it('ignores rows with missing or invalid dates', () => {
    const d = deriveAnalytics([{ activity_type: 'email_sent' }, { activity_type: 'email_sent', created_at: 'nope' }], '1m', NOW);
    expect(d.interactions).toBe(0);
  });

  it('formats change without dividing by zero', () => {
    expect(formatChange(5, 0)).toEqual({ text: 'new', trend: 'up' });
    expect(formatChange(0, 0)).toEqual({ text: '0%', trend: 'flat' });
    expect(formatChange(11, 10)).toEqual({ text: '+10%', trend: 'up' });
    expect(formatChange(5, 10)).toEqual({ text: '-50%', trend: 'down' });
  });
});
