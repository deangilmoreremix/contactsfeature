/**
 * Tests for AISalesIntelligencePanel.
 * Analysis calls the `lead-nurturing` edge function through invokeEdge (mocked here); real failures are shown to the
 * user (no fabricated nurture status), and demo contacts ask the backend for demo output with `demo: true`.
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const invokeEdge = vi.fn();

vi.mock('../utils/authedFetch', async () => {
  const actual = await vi.importActual<typeof import('../utils/authedFetch')>('../utils/authedFetch');
  return { ...actual, invokeEdge: (...a: unknown[]) => invokeEdge(...a) };
});

import { AISalesIntelligencePanel } from '../components/ai-sales-intelligence/AISalesIntelligencePanel';

const contact = {
  id: 'contact-123',
  name: 'John Doe',
  email: 'john@techcorp.com',
  company: 'TechCorp',
  role: 'CTO',
  industry: 'Technology',
  companySize: 150,
  currentStage: 'consideration',
  engagementScore: 75,
  lastContactedAt: '2024-01-15T10:00:00Z',
  painPoints: ['Scalability', 'Integration'],
  budget: '$50k-100k',
  timeline: 'Q2 2024',
};

const nurtureResponse = (probability = 0.75) => ({
  nurtureStrategy: {
    contentSequence: [
      { sendDate: '2024-01-16T10:00:00Z', type: 'email', subject: 'Follow up' },
      { sendDate: '2024-01-18T10:00:00Z', type: 'call', subject: 'Demo call' },
    ],
    conversionPrediction: { probability },
  },
});

const callbacks = () => ({
  onNurturePlan: vi.fn(),
  onOptimizeMessage: vi.fn(),
  onGenerateDiscovery: vi.fn(),
  onAnalyzeHealth: vi.fn(),
});

describe('AISalesIntelligencePanel', () => {
  beforeEach(() => {
    invokeEdge.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  describe('initial render', () => {
    it('renders the header, analyze button and engagement score', () => {
      render(<AISalesIntelligencePanel contact={contact} {...callbacks()} />);
      expect(screen.getByText('AI Sales Intelligence')).toBeInTheDocument();
      expect(screen.getByText('🔍 Analyze')).toBeInTheDocument();
      expect(screen.getByText('75%')).toBeInTheDocument();
      expect(screen.getByText('Engagement Score')).toBeInTheDocument();
    });

    it('shows defaults when engagement data is missing and does not call the backend by itself', () => {
      render(<AISalesIntelligencePanel contact={{ id: '2', name: 'Jane', email: 'j@c.com', company: 'C' }} />);
      expect(screen.getByText('0%')).toBeInTheDocument();
      expect(screen.getByText('--')).toBeInTheDocument();
      expect(invokeEdge).not.toHaveBeenCalled();
    });
  });

  describe('tabs', () => {
    it('defaults to overview and switches tabs', () => {
      render(<AISalesIntelligencePanel contact={contact} {...callbacks()} />);
      expect(screen.getByText('Conversion Probability')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Nurture'));
      expect(screen.getByText('No nurture sequence active')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Insights'));
      expect(screen.getByText('AI Insights')).toBeInTheDocument();
      expect(screen.getByText(/CTO typically responds well/)).toBeInTheDocument();
      expect(screen.getByText(/Technology companies often prioritize ROI/)).toBeInTheDocument();
    });

    it('asks for missing data in insights', () => {
      render(<AISalesIntelligencePanel contact={{ id: '2', name: 'Jane', email: 'j@c.com', company: 'C' }} />);
      fireEvent.click(screen.getByText('Insights'));
      expect(screen.getByText('Role information needed for better insights')).toBeInTheDocument();
      expect(screen.getByText('Industry context would improve recommendations')).toBeInTheDocument();
    });
  });

  describe('analysis', () => {
    it('calls lead-nurturing with the contact data and shows the conversion probability', async () => {
      invokeEdge.mockResolvedValue(nurtureResponse(0.75));
      render(<AISalesIntelligencePanel contact={contact} {...callbacks()} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));

      await waitFor(() => expect(screen.getAllByText('75%').length).toBe(2)); // engagement + probability
      expect(invokeEdge).toHaveBeenCalledTimes(1);
      const [fn, body] = invokeEdge.mock.calls[0];
      expect(fn).toBe('lead-nurturing');
      expect(body).toMatchObject({
        leadId: 'contact-123',
        leadData: { name: 'John Doe', email: 'john@techcorp.com', company: 'TechCorp', currentStage: 'consideration', engagementScore: 75 },
        nurtureGoals: ['awareness', 'consideration'],
      });
      expect(body.demo).toBeUndefined();
    });

    it('shows nurture sequence progress and next touch on the nurture tab', async () => {
      invokeEdge.mockResolvedValue(nurtureResponse());
      render(<AISalesIntelligencePanel contact={contact} {...callbacks()} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));
      await waitFor(() => expect(invokeEdge).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByText('Analyzing...')).not.toBeInTheDocument());

      fireEvent.click(screen.getByText('Nurture'));
      expect(screen.getByText('2/5 completed')).toBeInTheDocument();
      expect(screen.getByText('2024-01-16T10:00:00Z')).toBeInTheDocument();
      expect(screen.getByText('🟡 75%')).toBeInTheDocument();
    });

    it.each([
      [0.9, '🟢 90%'],
      [0.65, '🟡 65%'],
      [0.3, '🔴 30%'],
    ])('uses the probability indicator for %s', async (p, label) => {
      invokeEdge.mockResolvedValue(nurtureResponse(p));
      render(<AISalesIntelligencePanel contact={contact} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));
      await waitFor(() => expect(screen.queryByText('Analyzing...')).not.toBeInTheDocument());
      fireEvent.click(screen.getByText('Nurture'));
      expect(screen.getByText(label)).toBeInTheDocument();
    });

    it('shows a loading state while the request is in flight', async () => {
      let resolve!: (v: unknown) => void;
      invokeEdge.mockReturnValue(new Promise((r) => { resolve = r; }));
      render(<AISalesIntelligencePanel contact={contact} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));
      expect(await screen.findByText('Analyzing...')).toBeInTheDocument();
      resolve(nurtureResponse());
      await waitFor(() => expect(screen.getByText('🔍 Analyze')).toBeInTheDocument());
    });

    it('shows the real backend error and no nurture status when the request fails', async () => {
      invokeEdge.mockRejectedValue(new Error('Daily AI quota exceeded'));
      render(<AISalesIntelligencePanel contact={contact} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));
      expect(await screen.findByRole('alert')).toHaveTextContent('Daily AI quota exceeded');
      expect(screen.getByText('--')).toBeInTheDocument();
    });

    it('treats a response without a nurture strategy as an error instead of inventing one', async () => {
      invokeEdge.mockResolvedValue({});
      render(<AISalesIntelligencePanel contact={contact} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));
      expect(await screen.findByRole('alert')).toHaveTextContent('The analysis returned no nurture strategy.');
      expect(screen.getByText('--')).toBeInTheDocument();
    });

    it('flags demo contacts so the backend returns demo output', async () => {
      invokeEdge.mockResolvedValue(nurtureResponse());
      render(<AISalesIntelligencePanel contact={{ ...contact, isMockData: true }} />);
      fireEvent.click(screen.getByText('🔍 Analyze'));
      await waitFor(() => expect(invokeEdge).toHaveBeenCalled());
      expect(invokeEdge.mock.calls[0][1]).toMatchObject({ demo: true });
    });
  });

  describe('callbacks', () => {
    it('wires the overview buttons', () => {
      const cb = callbacks();
      render(<AISalesIntelligencePanel contact={contact} {...cb} />);
      fireEvent.click(screen.getByText('🚀 Generate Nurture Plan'));
      fireEvent.click(screen.getByText('💬 Optimize Message'));
      expect(cb.onNurturePlan).toHaveBeenCalledTimes(1);
      expect(cb.onOptimizeMessage).toHaveBeenCalledTimes(1);
    });

    it('wires the nurture tab buttons', () => {
      const cb = callbacks();
      render(<AISalesIntelligencePanel contact={contact} {...cb} />);
      fireEvent.click(screen.getByText('Nurture'));
      fireEvent.click(screen.getByText('🔍 Discovery Questions'));
      fireEvent.click(screen.getByText('❤️ Health Analysis'));
      fireEvent.click(screen.getByText('🚀 Create Nurture Plan'));
      expect(cb.onGenerateDiscovery).toHaveBeenCalledTimes(1);
      expect(cb.onAnalyzeHealth).toHaveBeenCalledTimes(1);
      expect(cb.onNurturePlan).toHaveBeenCalledTimes(1);
    });

    it('wires the insights tab buttons', () => {
      const cb = callbacks();
      render(<AISalesIntelligencePanel contact={contact} {...cb} />);
      fireEvent.click(screen.getByText('Insights'));
      fireEvent.click(screen.getByText('💬 Message Optimization'));
      fireEvent.click(screen.getByText('🔍 Generate Questions'));
      expect(cb.onOptimizeMessage).toHaveBeenCalledTimes(1);
      expect(cb.onGenerateDiscovery).toHaveBeenCalledTimes(1);
    });

    it('disables actions that have no handler', () => {
      render(<AISalesIntelligencePanel contact={contact} />);
      expect(screen.getByText('🚀 Generate Nurture Plan').closest('button')).toBeDisabled();
      expect(screen.getByText('💬 Optimize Message').closest('button')).toBeDisabled();
    });
  });
});
