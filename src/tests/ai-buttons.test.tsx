/**
 * AI buttons: useContactAI (score flow), AIEnhancedContactCard and CustomizableAIToolbar.
 * AI calls are mocked at the AIContext / webSearchService boundary. Real contacts surface real errors; demo contacts
 * (isExample / createdBy "demo") never call the AI services; demo web research comes from the demo fixtures.
 */
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';

const scoreContactAI = vi.fn();
const generateInsightsAI = vi.fn();
const enrichContactAI = vi.fn();
const generateEmailAI = vi.fn();
const updateContact = vi.fn();
const searchWithAI = vi.fn();
const storeContacts: any[] = [];

vi.mock('../contexts/AIContext', () => ({
  useContactAI: () => ({
    scoreContact: scoreContactAI,
    generateInsights: generateInsightsAI,
    enrichContact: enrichContactAI,
  }),
  useCommunicationAI: () => ({ generateEmail: generateEmailAI }),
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

import { useContactAI } from '../hooks/useContactAI';
import { AIEnhancedContactCard } from '../components/contacts/AIEnhancedContactCard';
import { CustomizableAIToolbar } from '../components/ui/CustomizableAIToolbar';

const realContact: any = {
  id: 'c-1',
  name: 'John Doe',
  firstName: 'John',
  lastName: 'Doe',
  email: 'john.doe@techcorp.com',
  company: 'TechCorp Inc',
  title: 'Senior Developer',
  phone: '+1-555-0123',
  industry: 'Technology',
  sources: ['LinkedIn'],
  interestLevel: 'hot',
  status: 'lead',
  createdBy: 'user',
  notes: '',
};

const demoContact: any = { ...realContact, id: 'demo-1', createdBy: 'demo', isMockData: true };

const useStore = (...contacts: any[]) => {
  storeContacts.splice(0, storeContacts.length, ...contacts);
};

beforeEach(() => {
  [scoreContactAI, generateInsightsAI, enrichContactAI, generateEmailAI, updateContact, searchWithAI].forEach((m) => m.mockReset());
  updateContact.mockResolvedValue({});
  useStore(realContact, demoContact);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useContactAI', () => {
  it('scores a real contact through the AI context and stores the rounded score', async () => {
    scoreContactAI.mockResolvedValue({ overall: 81.6, reasoning: ['Strong fit', 'Active buyer'] });
    const { result } = renderHook(() => useContactAI('c-1'));

    await act(async () => { await result.current.scoreContact(); });

    expect(scoreContactAI).toHaveBeenCalledWith(realContact, { skipIfMock: true });
    expect(result.current.aiScore).toBe(82);
    expect(updateContact).toHaveBeenCalledWith('c-1', {
      aiScore: 82,
      notes: 'AI Analysis: Strong fit. Active buyer',
    });
    expect(result.current.error).toBeNull();
    expect(result.current.isAnalyzing).toBe(false);
  });

  it('exposes the real error when scoring fails and does not change the contact', async () => {
    scoreContactAI.mockRejectedValue(new Error('Daily AI quota exceeded'));
    const { result } = renderHook(() => useContactAI('c-1'));

    await act(async () => { await result.current.scoreContact(); });

    expect(result.current.error).toBe('Daily AI quota exceeded');
    expect(result.current.aiScore).toBeNull();
    expect(updateContact).not.toHaveBeenCalled();

    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  it('rejects contacts with invalid data before calling the AI service', async () => {
    useStore({ ...realContact, email: 'not-an-email' });
    const { result } = renderHook(() => useContactAI('c-1'));
    await act(async () => { await result.current.scoreContact(); });
    expect(result.current.error).toContain('Invalid email format');
    expect(scoreContactAI).not.toHaveBeenCalled();
  });

  it('scores demo contacts locally without calling the AI service', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useContactAI('demo-1'));
      let p!: Promise<void>;
      act(() => { p = result.current.scoreContact(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); await p; });

      expect(scoreContactAI).not.toHaveBeenCalled();
      expect(result.current.aiScore).toBeGreaterThanOrEqual(60);
      expect(result.current.aiScore).toBeLessThanOrEqual(99);
      expect(updateContact).toHaveBeenCalledWith('demo-1', expect.objectContaining({
        aiScore: result.current.aiScore,
        notes: expect.stringContaining('AI Analysis: Demo contact scored'),
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads generated insights and surfaces insight errors', async () => {
    generateInsightsAI.mockResolvedValueOnce([{ id: 'i1', title: 'Upsell' }]);
    const { result } = renderHook(() => useContactAI('c-1'));
    await act(async () => { await result.current.generateInsights(); });
    expect(generateInsightsAI).toHaveBeenCalledWith(realContact, ['opportunity', 'recommendation']);
    expect(result.current.aiInsights).toEqual([{ id: 'i1', title: 'Upsell' }]);

    generateInsightsAI.mockRejectedValueOnce(new Error('Responses API unavailable'));
    await act(async () => { await result.current.generateInsights(); });
    expect(result.current.error).toBe('Responses API unavailable');
  });
});

describe('AIEnhancedContactCard', () => {
  const renderCard = (props: Record<string, unknown> = {}, contact = realContact) =>
    render(<AIEnhancedContactCard contact={contact} isSelected={false} onSelect={() => {}} onClick={() => {}} {...props} />);

  it('offers "Click to get AI score" for unscored contacts and scores on click', async () => {
    scoreContactAI.mockResolvedValue({ overall: 77, reasoning: ['Good'] });
    renderCard();
    fireEvent.click(screen.getByTestId('ai-score-button'));
    await waitFor(() => expect(scoreContactAI).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('ai-score-display')).toHaveTextContent('77');
    expect(updateContact).toHaveBeenCalledWith('c-1', expect.objectContaining({ aiScore: 77 }));
  });

  it('shows the existing score for scored contacts without re-analysing', () => {
    useStore({ ...realContact, aiScore: 64 });
    renderCard({}, { ...realContact, aiScore: 64 });
    expect(screen.getByTestId('ai-score-display')).toHaveTextContent('64');
    expect(screen.queryByTestId('ai-score-button')).not.toBeInTheDocument();
    expect(scoreContactAI).not.toHaveBeenCalled();
  });

  it('displays the real error and lets the user dismiss it', async () => {
    scoreContactAI.mockRejectedValue(new Error('Network error'));
    renderCard();
    fireEvent.click(screen.getByTestId('ai-score-button'));
    expect(await screen.findByText('Network error')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Dismiss error'));
    expect(screen.queryByText('Network error')).not.toBeInTheDocument();
  });

  it('delegates analysis to onAnalyze when provided', async () => {
    const onAnalyze = vi.fn().mockResolvedValue(true);
    renderCard({ onAnalyze });
    fireEvent.click(screen.getByTestId('ai-score-button'));
    await waitFor(() => expect(onAnalyze).toHaveBeenCalledWith(realContact));
    expect(scoreContactAI).not.toHaveBeenCalled();
  });

  it('records feedback locally after a score exists', () => {
    useStore({ ...realContact, aiScore: 64 });
    renderCard({}, { ...realContact, aiScore: 64 });
    fireEvent.click(screen.getByTitle('Good AI analysis'));
    expect(JSON.parse(localStorage.getItem('smartcrm:ai_feedback') || '{}')['c-1']).toMatchObject({ type: 'positive' });
    fireEvent.click(screen.getByTitle('Poor AI analysis'));
    expect(JSON.parse(localStorage.getItem('smartcrm:ai_feedback') || '{}')['c-1']).toMatchObject({ type: 'negative' });
  });
});

describe('CustomizableAIToolbar', () => {
  const webResult = {
    content: 'TechCorp raised a Series B and is hiring engineers across several teams in the region.',
    sources: [{ url: 'https://techcorp.example/news', title: 'TechCorp news', domain: 'techcorp.example' }],
  };

  const renderToolbar = (entityData = realContact) =>
    render(
      <CustomizableAIToolbar
        entityType="contact"
        entityId={entityData.id}
        entityData={entityData}
        location="contactCards"
        layout="grid"
        size="sm"
        showCustomizeButton={false}
      />
    );

  it('renders the four quick actions and the AI Goals button', () => {
    renderToolbar();
    expect(screen.getByText('AI Goals')).toBeInTheDocument();
    ['Lead Score', 'Email AI', 'Enrich', 'Insights'].forEach((l) => expect(screen.getByText(l)).toBeInTheDocument());
  });

  it('Lead Score researches the company, scores the contact with the research and shows Done!', async () => {
    searchWithAI.mockResolvedValue(webResult);
    scoreContactAI.mockResolvedValue({ overall: 88 });
    renderToolbar();
    fireEvent.click(screen.getByTestId('leadscoring-button'));

    expect(await screen.findByText('Done!')).toBeInTheDocument();
    expect(searchWithAI).toHaveBeenCalledWith(
      expect.stringContaining('TechCorp Inc'),
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ demoContact: realContact, includeSources: true })
    );
    expect(scoreContactAI).toHaveBeenCalledWith(realContact, expect.objectContaining({
      skipIfMock: true,
      webResearch: webResult.content,
      companyContext: webResult.sources,
    }));
  });

  it('Email AI generates an introduction email', async () => {
    searchWithAI.mockResolvedValue(webResult);
    generateEmailAI.mockResolvedValue({ subject: 's', body: 'b' });
    renderToolbar();
    fireEvent.click(screen.getByTestId('emailpersonalization-button'));
    expect(await screen.findByText('Done!')).toBeInTheDocument();
    expect(generateEmailAI).toHaveBeenCalledWith(realContact, 'introduction', expect.objectContaining({ webResearch: webResult.content }));
  });

  it('Enrich and Insights call the matching AI context methods', async () => {
    searchWithAI.mockResolvedValue(webResult);
    enrichContactAI.mockResolvedValue({});
    generateInsightsAI.mockResolvedValue([{ id: 1 }, { id: 2 }]);
    renderToolbar();

    fireEvent.click(screen.getByTestId('contactenrichment-button'));
    await waitFor(() => expect(enrichContactAI).toHaveBeenCalledWith(realContact, 'basic'));
    await waitFor(() => expect(screen.queryByText('Processing...')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('businessintelligence-button'));
    await waitFor(() => expect(generateInsightsAI).toHaveBeenCalledWith(realContact, ['opportunity', 'prediction']));
  });

  it('shows a retry state with the real error when research fails', async () => {
    searchWithAI.mockRejectedValue(new Error('Web search unavailable'));
    renderToolbar();
    fireEvent.click(screen.getByTestId('leadscoring-button'));
    expect(await screen.findByText('Failed - retry')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Web search unavailable');
    expect(scoreContactAI).not.toHaveBeenCalled();
  });

  it('passes demo contacts to the web search service so it can answer from demo fixtures', async () => {
    searchWithAI.mockResolvedValue(webResult);
    scoreContactAI.mockResolvedValue({ overall: 70 });
    renderToolbar(demoContact);
    fireEvent.click(screen.getByTestId('leadscoring-button'));
    await screen.findByText('Done!');
    expect(searchWithAI.mock.calls[0][3]).toMatchObject({ demoContact });
  });

  it('AI Goals opens the goals site in a new tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    renderToolbar();
    fireEvent.click(screen.getByText('AI Goals'));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//), '_blank');
  });
});
