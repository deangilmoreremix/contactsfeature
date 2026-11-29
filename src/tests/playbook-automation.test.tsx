import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PlaybookAutomation } from '../components/ai-sales-intelligence/PlaybookAutomation';

describe('PlaybookAutomation', () => {
  it('renders nothing when the model returned none of the lists', () => {
    const { container } = render(<PlaybookAutomation data={{ recommendedActions: [], automationSequence: [], triggers: [] }} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders the sequence and every non-empty list', () => {
    render(<PlaybookAutomation data={{
      recommendedActions: ['Book a demo'], triggers: ['Opened twice'], conditions: ['No reply in 3 days'],
      successMetrics: ['Demo booked'], fallbackActions: ['Switch to LinkedIn'],
      automationSequence: [{ step: 1, channel: 'email', delayDays: 0, action: 'Intro email' }, { step: 2, channel: 'call', delayDays: 3, action: 'Follow-up call' }],
    }} />);
    expect(screen.getByText('Intro email')).toBeTruthy();
    expect(screen.getByText('after 3 days')).toBeTruthy();
    for (const t of ['Recommended actions', 'Triggers', 'Conditions', 'Success metrics', 'Fallback actions']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getByText('Switch to LinkedIn')).toBeTruthy();
  });
});
