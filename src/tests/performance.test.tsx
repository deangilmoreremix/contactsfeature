/**
 * Responsiveness checks for the AI contact card / toolbar with a mocked AI backend:
 * many cards render and score concurrently, repeated mount/unmount works, and failures are reported promptly.
 * Time budgets are deliberately generous (CI machines vary); they catch accidental O(n^2) work or hangs, not micro-timings.
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const scoreContactAI = vi.fn();
const updateContact = vi.fn();
const searchWithAI = vi.fn();
const storeContacts: any[] = [];

vi.mock('../contexts/AIContext', () => ({
  useContactAI: () => ({ scoreContact: scoreContactAI, generateInsights: vi.fn(), enrichContact: vi.fn() }),
  useCommunicationAI: () => ({ generateEmail: vi.fn() }),
}));

vi.mock('../hooks/useContactStore', () => {
  const useContactStore: any = (selector?: (s: any) => unknown) => {
    const state = { contacts: storeContacts, updateContact };
    return selector ? selector(state) : state;
  };
  return { useContactStore };
});

vi.mock('../services/webSearchService', () => ({
  webSearchService: { searchWithAI: (...a: unknown[]) => searchWithAI(...a) },
}));

import { AIEnhancedContactCard } from '../components/contacts/AIEnhancedContactCard';
import { CustomizableAIToolbar } from '../components/ui/CustomizableAIToolbar';

const makeContact = (i: number): any => ({
  id: `perf-${i}`,
  name: `Performance User ${i}`,
  firstName: 'Performance',
  lastName: `User${i}`,
  email: `perf${i}@test.com`,
  company: 'Test Corp',
  title: 'Tester',
  phone: '+1-555-0123',
  industry: 'Technology',
  sources: ['Test'],
  interestLevel: 'hot',
  status: 'lead',
  createdBy: 'user',
});

const setStore = (contacts: any[]) => storeContacts.splice(0, storeContacts.length, ...contacts);

beforeEach(() => {
  scoreContactAI.mockReset();
  updateContact.mockReset();
  searchWithAI.mockReset();
  updateContact.mockResolvedValue({});
  scoreContactAI.mockResolvedValue({ overall: 80, reasoning: ['ok'] });
  searchWithAI.mockResolvedValue({ content: 'research', sources: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const card = (c: any) => (
  <AIEnhancedContactCard key={c.id} contact={c} isSelected={false} onSelect={() => {}} onClick={() => {}} />
);

describe('AI buttons responsiveness', () => {
  it('renders 50 contact cards within a generous time budget', () => {
    const contacts = Array.from({ length: 50 }, (_, i) => makeContact(i));
    setStore(contacts);
    const start = performance.now();
    render(<>{contacts.map(card)}</>);
    const duration = performance.now() - start;
    expect(screen.getAllByTestId('contact-card')).toHaveLength(50);
    expect(duration).toBeLessThan(10000);
  });

  it('scores several cards concurrently and each shows its own score', async () => {
    const contacts = Array.from({ length: 5 }, (_, i) => makeContact(i));
    setStore(contacts);
    render(<>{contacts.map(card)}</>);

    screen.getAllByTestId('ai-score-button').forEach((b) => fireEvent.click(b));

    await waitFor(() => expect(screen.getAllByTestId('ai-score-display')).toHaveLength(5), { timeout: 5000 });
    expect(scoreContactAI).toHaveBeenCalledTimes(5);
    expect(updateContact).toHaveBeenCalledTimes(5);
    screen.getAllByTestId('ai-score-display').forEach((el) => expect(el).toHaveTextContent('80'));
  });

  it('repeated mount, score and unmount cycles stay correct', async () => {
    for (let i = 0; i < 10; i++) {
      const c = makeContact(i);
      setStore([c]);
      render(card(c));
      fireEvent.click(screen.getByTestId('ai-score-button'));
      await waitFor(() => expect(screen.getByTestId('ai-score-display')).toBeInTheDocument());
      cleanup();
    }
    expect(scoreContactAI).toHaveBeenCalledTimes(10);
  });

  it('toolbar Lead Score finishes (research + scoring) promptly', async () => {
    const c = makeContact(0);
    render(
      <CustomizableAIToolbar entityType="contact" entityId={c.id} entityData={c} location="contactCards" layout="grid" size="sm" />
    );
    const start = performance.now();
    fireEvent.click(screen.getByText('Lead Score'));
    await screen.findByText('Done!', undefined, { timeout: 5000 });
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('reports a failed analysis immediately and allows a retry', async () => {
    const c = makeContact(0);
    setStore([c]);
    scoreContactAI.mockRejectedValueOnce(new Error('Network error'));
    render(card(c));

    const start = performance.now();
    fireEvent.click(screen.getByTestId('ai-score-button'));
    expect(await screen.findByText('Network error')).toBeInTheDocument();
    expect(performance.now() - start).toBeLessThan(1000);

    fireEvent.click(screen.getByTestId('ai-score-button'));
    expect(await screen.findByTestId('ai-score-display')).toHaveTextContent('80');
  });
});
