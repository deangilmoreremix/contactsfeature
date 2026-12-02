/**
 * Tests for AdaptivePlaybookGenerator.
 * Generation calls the `adaptive-playbook` edge function through invokeEdge (mocked here). Real failures are shown to
 * the user (no fabricated playbook); demo deals ask the backend for demo output with `demo: true`.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const invokeEdge = vi.fn();

vi.mock('../utils/authedFetch', async () => {
  const actual = await vi.importActual<typeof import('../utils/authedFetch')>('../utils/authedFetch');
  return { ...actual, invokeEdge: (...a: unknown[]) => invokeEdge(...a) };
});

// Generated playbooks are cached per deal; keep every test isolated.
vi.mock('../services/cache.service', () => ({
  cacheService: { get: () => undefined, set: () => undefined },
}));

import { AdaptivePlaybookGenerator } from '../components/ai-sales-intelligence/AdaptivePlaybookGenerator';

const mockDeal = {
  id: 'deal-1',
  name: 'John Doe',
  value: 50000,
  company: 'Tech Corp',
  stage: 'prospect',
  competitors: ['Competitor A', 'Competitor B'],
  stakeholders: [],
  industry: 'Technology',
  companySize: 100,
};

const mockPlaybookResponse = {
  data: {
    strategy: {
      name: 'Strategic Account Development',
      description: 'Comprehensive approach to win the deal',
      confidence: 0.85,
      rationale: 'Based on company size and industry fit',
    },
    phases: [
      {
        id: 'phase-1',
        name: 'Discovery',
        timeline: '2 weeks',
        objectives: ['Understand needs', 'Identify stakeholders'],
        tactics: [
          {
            id: 'tactic-1',
            name: 'Initial Meeting',
            description: 'Schedule discovery call',
            priority: 'high',
            estimatedEffort: '2 hours',
            successMetrics: ['Meeting completed', 'Requirements gathered'],
          },
        ],
        milestones: [
          {
            id: 'milestone-1',
            name: 'Discovery Complete',
            description: 'All requirements gathered',
            dueDate: '2024-02-01',
            owner: 'Sales Rep',
            status: 'pending',
          },
        ],
      },
    ],
    riskMitigation: [
      { risk: 'Budget constraints', probability: 0.3, impact: 'High', mitigation: 'Prepare alternative pricing options' },
    ],
    successIndicators: [{ metric: 'Stakeholder engagement', target: '80%', current: '60%', status: 'on_track' }],
    competitivePositioning: {
      strengths: ['Better integration', 'Superior support'],
      weaknesses: ['Higher price'],
      differentiation: ['AI-powered features'],
      winThemes: ['Innovation', 'ROI'],
    },
  },
};

const renderGenerator = (props: Record<string, unknown> = {}, deal: any = mockDeal) =>
  render(<AdaptivePlaybookGenerator deal={deal} onGenerate={() => {}} onCustomize={() => {}} onExecutePhase={() => {}} {...props} />);

const generate = async () => {
  fireEvent.click(screen.getByText('🎯 Generate Playbook'));
  await screen.findByText('Strategic Account Development');
};

describe('AdaptivePlaybookGenerator', () => {
  beforeEach(() => {
    invokeEdge.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  describe('initial render', () => {
    it('shows the deal summary and a generate call to action', () => {
      renderGenerator();
      expect(screen.getByText('Adaptive Sales Playbook')).toBeInTheDocument();
      expect(screen.getByText('GPT-5 powered strategy for John Doe')).toBeInTheDocument();
      expect(screen.getByText('$50,000')).toBeInTheDocument();
      expect(screen.getByText('prospect')).toBeInTheDocument();
      expect(screen.getByText('Tech Corp')).toBeInTheDocument();
      expect(screen.getByText('Technology')).toBeInTheDocument();
      expect(screen.getByText('🎯 Generate Playbook')).toBeInTheDocument();
      expect(invokeEdge).not.toHaveBeenCalled();
    });

    it('falls back to TBD / Unknown for a missing value or industry', () => {
      renderGenerator({}, { ...mockDeal, value: undefined, industry: undefined });
      expect(screen.getByText('$TBD')).toBeInTheDocument();
      expect(screen.getByText('Unknown')).toBeInTheDocument();
    });
  });

  describe('generation', () => {
    it('calls the adaptive-playbook edge function with the deal and renders the strategy', async () => {
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator();
      await generate();

      expect(invokeEdge).toHaveBeenCalledTimes(1);
      const [fn, body] = invokeEdge.mock.calls[0];
      expect(fn).toBe('adaptive-playbook');
      expect(body).toMatchObject({ contact: mockDeal, currentStage: 'prospect', playbookType: 'comprehensive' });
      expect(body.demo).toBeUndefined();
      expect(screen.getByText('Comprehensive approach to win the deal')).toBeInTheDocument();
    });

    it('sends the selected playbook type', async () => {
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator();
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'aggressive' } });
      await generate();
      expect(invokeEdge.mock.calls[0][1]).toMatchObject({ playbookType: 'aggressive', automationType: 'aggressive' });
    });

    it('flags demo deals so the backend answers with demo output', async () => {
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator({}, { ...mockDeal, isMockData: true });
      await generate();
      expect(invokeEdge.mock.calls[0][1]).toMatchObject({ demo: true });
    });

    it('shows the real failure message and no playbook when generation fails', async () => {
      invokeEdge.mockRejectedValue(new Error('Daily AI quota exceeded'));
      renderGenerator();
      fireEvent.click(screen.getByText('🎯 Generate Playbook'));
      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to generate playbook: Daily AI quota exceeded');
      expect(screen.queryByText('Strategic Account Development')).not.toBeInTheDocument();
      // the call to action comes back so the user can retry
      expect(screen.getByText('🎯 Generate Playbook')).toBeInTheDocument();
    });

    it('treats an empty response as an error instead of inventing a playbook', async () => {
      invokeEdge.mockResolvedValue({});
      renderGenerator();
      fireEvent.click(screen.getByText('🎯 Generate Playbook'));
      expect(await screen.findByRole('alert')).toHaveTextContent('No playbook data received from API');
    });

    it('clears a previous error when generation is retried', async () => {
      invokeEdge.mockRejectedValueOnce(new Error('boom'));
      renderGenerator();
      fireEvent.click(screen.getByText('🎯 Generate Playbook'));
      await screen.findByRole('alert');

      invokeEdge.mockResolvedValueOnce(mockPlaybookResponse);
      fireEvent.click(screen.getByText('🎯 Generate Playbook'));
      await screen.findByText('Strategic Account Development');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('disables the header generate button while generating', async () => {
      let resolve!: (v: unknown) => void;
      invokeEdge.mockReturnValue(new Promise((r) => { resolve = r; }));
      renderGenerator();
      fireEvent.click(screen.getByText('🎯 Generate Playbook'));
      await waitFor(() => expect(screen.getByText('Generating...')).toBeInTheDocument());
      resolve(mockPlaybookResponse);
      await screen.findByText('Strategic Account Development');
    });
  });

  describe('playbook display', () => {
    beforeEach(async () => {
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator();
      await generate();
    });

    it('displays the strategy overview with confidence', () => {
      expect(screen.getByText('Confidence:')).toBeInTheDocument();
      expect(screen.getByText('85%')).toBeInTheDocument();
    });

    it('displays success indicators', () => {
      expect(screen.getByText('Success Indicators')).toBeInTheDocument();
      expect(screen.getByText('Stakeholder engagement')).toBeInTheDocument();
      expect(screen.getByText('Target: 80%')).toBeInTheDocument();
      expect(screen.getByText('Current: 60%')).toBeInTheDocument();
    });

    it('displays phases and expands tactics and milestones on click', async () => {
      expect(screen.getByText('Strategy Phases')).toBeInTheDocument();
      expect(screen.getByText('Phase 1: Discovery')).toBeInTheDocument();
      expect(screen.getByText('2 weeks')).toBeInTheDocument();
      expect(screen.getByText('1 tactics')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Phase 1: Discovery'));
      expect(await screen.findByText('Understand needs')).toBeInTheDocument();
      expect(screen.getByText('Initial Meeting')).toBeInTheDocument();
      expect(screen.getByText('Discovery Complete')).toBeInTheDocument();
    });

    it('displays risk mitigation', () => {
      expect(screen.getByText('Risk Mitigation')).toBeInTheDocument();
      expect(screen.getByText('Budget constraints')).toBeInTheDocument();
      expect(screen.getByText('Probability: 30%')).toBeInTheDocument();
      expect(screen.getByText('Prepare alternative pricing options')).toBeInTheDocument();
    });

    it('displays competitive positioning', () => {
      expect(screen.getByText('Competitive Positioning')).toBeInTheDocument();
      expect(screen.getByText('Better integration')).toBeInTheDocument();
      expect(screen.getByText('Innovation')).toBeInTheDocument();
    });
  });

  describe('user interactions', () => {
    it('calls onExecutePhase with the phase id', async () => {
      const onExecutePhase = vi.fn();
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator({ onExecutePhase });
      await generate();
      fireEvent.click(screen.getByLabelText('Execute phase Discovery'));
      expect(onExecutePhase).toHaveBeenCalledWith('phase-1');
    });

    it('calls onCustomize when provided', async () => {
      const onCustomize = vi.fn();
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator({ onCustomize });
      await generate();
      fireEvent.click(screen.getByText('🎨 Customize Strategy'));
      expect(onCustomize).toHaveBeenCalledTimes(1);
    });

    it('regenerates the playbook and notifies onGenerate', async () => {
      const onGenerate = vi.fn();
      invokeEdge.mockResolvedValue(mockPlaybookResponse);
      renderGenerator({ onGenerate });
      await generate();
      fireEvent.click(screen.getByText('🔄 Regenerate'));
      await waitFor(() => expect(invokeEdge).toHaveBeenCalledTimes(2));
      expect(onGenerate).toHaveBeenCalledTimes(1);
    });
  });
});
