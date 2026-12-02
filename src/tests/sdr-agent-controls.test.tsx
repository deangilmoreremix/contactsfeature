/**
 * Comprehensive tests for SDR Agent User Controls System
 * Tests the complete SDR Agent configuration and campaign building functionality
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SDRAgentConfigurator } from '../components/sdr/SDRAgentConfigurator';
import { CampaignBuilder } from '../components/sdr/CampaignBuilder';
import { SDRPreferencesService } from '../services/sdrPreferencesService';
import { VoiceAgentPanel } from '../components/VoiceAgentPanel';
import { VideoAgentPanel } from '../components/VideoAgentPanel';
import { HeatmapPanel } from '../components/HeatmapPanel';
import { PlaybooksPanel } from '../components/PlaybooksPanel';
import { NETWORK_ERROR_TEXT } from './netlifyTestUtils';

// Mock dependencies
vi.mock('../services/sdrPreferencesService', () => ({
  SDRPreferencesService: {
    saveUserPreferences: vi.fn(),
    loadUserPreferences: vi.fn(),
    saveCampaignTemplate: vi.fn(),
    loadCampaignTemplates: vi.fn(),
    getDefaultPreferences: vi.fn()
  }
}));

// Signed-in Supabase session for callNetlify; campaign templates are inserted into `sdr_campaigns`.
const insertCampaign = vi.fn();
vi.mock('../lib/supabase', async () => {
  const base = (await import('./netlifyTestUtils')).signedInSupabaseModule({
    from: () => ({ insert: (...a: unknown[]) => ({ select: () => ({ maybeSingle: () => insertCampaign(...a) }) }) }),
  });
  return { ...base, getCurrentUser: async () => ({ id: 'user-1' }) };
});

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe('SDR Agent User Controls System', () => {
  const mockUserPreferences = {
    userId: 'demo-user',
    agentId: 'voice-agent',
    campaignLength: 5,
    tone: 'professional' as const,
    channels: ['email' as const, 'linkedin' as const],
    personalizationLevel: 'high' as const,
    primaryChannel: 'email' as const,
    messageDelay: 24,
    timingRules: {
      timezone: 'America/New_York',
      businessHoursOnly: true,
      respectWeekends: false,
      maxPerDay: 5,
      maxPerWeek: 25
    },
    followUpRules: [],
    successCriteria: {
      opened: { weight: 0.3, action: 'continue' as const },
      clicked: { weight: 0.5, action: 'escalate' as const },
      replied: { weight: 1.0, action: 'handover' as const },
      unsubscribed: { weight: -1.0, action: 'stop' as const }
    },
    objectionHandling: [],
    competitorStrategy: {
      knownCompetitors: ['Competitor A', 'Competitor B'],
      positioning: 'value-driven'
    },
    branding: {
      companyName: 'Test Company',
      signature: 'Best regards, SDR Team'
    },
    aiSettings: {
      model: 'gpt-4' as const,
      temperature: 0.7,
      maxTokens: 1000
    },
    customPrompts: {
      general: 'Use professional language and focus on value proposition.'
    }
  };

  const mockCampaignSequence = [
    {
      id: 'step-1',
      day: 0,
      type: 'email',
      template: 'introduction',
      subject: 'Introduction to SmartCRM',
      delay: 3,
      conditions: []
    },
    {
      id: 'step-2',
      day: 3,
      type: 'linkedin',
      template: 'follow-up',
      delay: 5,
      conditions: []
    }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('SDRAgentConfigurator Component', () => {
    const mockOnSave = vi.fn();
    const mockOnClose = vi.fn();

    it('should render with proper structure and tabs', () => {
      render(
        <SDRAgentConfigurator
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onClose={mockOnClose}
        />
      );

      expect(screen.getByText('Configure Voice Agent')).toBeInTheDocument();
      expect(screen.getByText('Basic Settings')).toBeInTheDocument();
      expect(screen.getByText('Timing & Schedule')).toBeInTheDocument();
      expect(screen.getByText('Advanced')).toBeInTheDocument();
      expect(screen.getByText('AI Settings')).toBeInTheDocument();
    });

    it('should display current configuration values', () => {
      render(
        <SDRAgentConfigurator
          agentId="voice-agent"
          agentName="Voice Agent"
          currentConfig={mockUserPreferences}
          onSave={mockOnSave}
          onClose={mockOnClose}
        />
      );

      // selects display the label of the selected option
      expect(screen.getByDisplayValue('Five Touch (5 messages)')).toBeInTheDocument(); // campaignLength
      expect(screen.getByDisplayValue('Professional')).toBeInTheDocument(); // tone

      fireEvent.click(screen.getByText('Timing & Schedule'));
      expect(screen.getByDisplayValue('24')).toBeInTheDocument(); // messageDelay
    });

    it('should show Campaign Builder button', () => {
      render(
        <SDRAgentConfigurator
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onClose={mockOnClose}
        />
      );

      expect(screen.getByText('Campaign Builder')).toBeInTheDocument();
    });

    it('should save configuration successfully', async () => {
      const { SDRPreferencesService } = await import('../services/sdrPreferencesService');
      vi.mocked(SDRPreferencesService.saveUserPreferences).mockResolvedValue(mockUserPreferences);

      render(
        <SDRAgentConfigurator
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onClose={mockOnClose}
        />
      );

      const saveButton = screen.getByText('Save Configuration');
      fireEvent.click(saveButton);

      await waitFor(() => {
        expect(mockOnSave).toHaveBeenCalled();
        expect(mockOnClose).toHaveBeenCalled();
      });
    });

    it('should validate configuration before saving', async () => {
      render(
        <SDRAgentConfigurator
          agentId="voice-agent"
          agentName="Voice Agent"
          currentConfig={{ ...mockUserPreferences, campaignLength: 25 }}
          onSave={mockOnSave}
          onClose={mockOnClose}
        />
      );

      fireEvent.click(screen.getByText('Save Configuration'));

      // invalid configuration is reported and nothing is saved
      expect(await screen.findByText('Campaign length must be between 1 and 20 messages')).toBeInTheDocument();
      expect(mockOnSave).not.toHaveBeenCalled();
      expect(mockOnClose).not.toHaveBeenCalled();
    });

    it('should show the real error when saving fails and stay open', async () => {
      mockOnSave.mockRejectedValue(new Error('Save failed'));

      render(
        <SDRAgentConfigurator
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onClose={mockOnClose}
        />
      );

      fireEvent.click(screen.getByText('Save Configuration'));

      expect(await screen.findByText('Failed to save configuration: Save failed')).toBeInTheDocument();
      expect(mockOnClose).not.toHaveBeenCalled();
    });
  });

  describe('CampaignBuilder Component', () => {
    const mockOnSave = vi.fn();
    const mockOnPreview = vi.fn();
    const mockOnClose = vi.fn();

    it('should render with drag-and-drop interface', () => {
      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onPreview={mockOnPreview}
          onClose={mockOnClose}
        />
      );

      expect(screen.getByText('Campaign Builder - Voice Agent')).toBeInTheDocument();
      expect(screen.getByText('Design your personalized SDR campaign sequence')).toBeInTheDocument();
      expect(screen.getByText('Campaign Sequence')).toBeInTheDocument();
    });

    it('should display initial campaign step', () => {
      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onPreview={mockOnPreview}
          onClose={mockOnClose}
        />
      );

      expect(screen.getByText('Day 0')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Email')).toBeInTheDocument(); // channel select
      expect(screen.getByDisplayValue('Introduction')).toBeInTheDocument(); // template select
      expect(screen.getByDisplayValue('Introduction to SmartCRM')).toBeInTheDocument(); // subject
    });

    it('should allow adding new campaign steps', () => {
      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          onSave={mockOnSave}
          onPreview={mockOnPreview}
          onClose={mockOnClose}
        />
      );

      const addButton = screen.getByText('Add Campaign Step');
      fireEvent.click(addButton);

      expect(screen.getByText('Day 0')).toBeInTheDocument();
      expect(screen.getByText('Day 3')).toBeInTheDocument(); // new steps are scheduled 3 days after the last one
      expect(screen.getByText('Total Steps: 2')).toBeInTheDocument();
    });

    it('should allow removing campaign steps', () => {
      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          initialSequence={mockCampaignSequence}
          onSave={mockOnSave}
          onPreview={mockOnPreview}
          onClose={mockOnClose}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Remove step 1' }));

      expect(screen.queryByText('Day 0')).not.toBeInTheDocument();
      expect(screen.getByText('Day 3')).toBeInTheDocument();
      // the last remaining step cannot be removed
      expect(screen.getByRole('button', { name: 'Remove step 1' })).toBeDisabled();
    });

    it('should save the campaign into sdr_campaigns for the signed-in user', async () => {
      insertCampaign.mockResolvedValue({ data: { id: 'template-1' }, error: null });

      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          initialSequence={mockCampaignSequence}
          onSave={mockOnSave}
          onPreview={mockOnPreview}
          onClose={mockOnClose}
        />
      );

      const saveButton = screen.getByText('Save Template').closest('button');
      expect(saveButton).toBeDisabled(); // a template name is required
      fireEvent.change(screen.getByPlaceholderText('My Custom Campaign'), { target: { value: 'Test Campaign' } });
      fireEvent.click(saveButton!);

      expect(await screen.findByText('Campaign saved.')).toBeInTheDocument();
      expect(insertCampaign).toHaveBeenCalledWith(expect.objectContaining({
        user_id: 'user-1',
        name: 'Test Campaign',
        agent_id: 'voice-agent',
        total_steps: 2,
        duration_days: 3,
      }));
      expect(mockOnSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'template-1', name: 'Test Campaign', agentId: 'voice-agent' }));
    });

    it('should show the database error when saving the campaign fails', async () => {
      insertCampaign.mockResolvedValue({ data: null, error: { message: 'permission denied for table sdr_campaigns' } });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      render(<CampaignBuilder agentId="voice-agent" agentName="Voice Agent" onSave={mockOnSave} onClose={mockOnClose} />);
      fireEvent.change(screen.getByPlaceholderText('My Custom Campaign'), { target: { value: 'Test Campaign' } });
      fireEvent.click(screen.getByText('Save Template'));

      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to save campaign: permission denied for table sdr_campaigns');
      expect(mockOnSave).not.toHaveBeenCalled();
    });

    it('should show campaign statistics', () => {
      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          initialSequence={mockCampaignSequence}
          onSave={mockOnSave}
          onPreview={mockOnPreview}
          onClose={mockOnClose}
        />
      );

      expect(screen.getByText('Total Steps: 2')).toBeInTheDocument();
      expect(screen.getByText('Duration: 3 days')).toBeInTheDocument(); // day of the last step
      expect(screen.getByText('Channels Used: 2')).toBeInTheDocument();
      expect(screen.getByText('Avg Delay: 5 days')).toBeInTheDocument();
    });
  });

  describe('SDR Panel Settings Integration', () => {
    describe('VoiceAgentPanel Settings', () => {
      it('should show settings button', () => {
        render(<VoiceAgentPanel />);
        expect(screen.getByTitle('Configure Voice Agent Settings')).toBeInTheDocument();
      });

      it('should open settings modal when clicked', () => {
        render(<VoiceAgentPanel />);
        const settingsButton = screen.getByTitle('Configure Voice Agent Settings');
        fireEvent.click(settingsButton);

        expect(screen.getByText('Configure Voice Agent')).toBeInTheDocument();
      });
    });

    describe('VideoAgentPanel Settings', () => {
      it('should show settings button', () => {
        render(<VideoAgentPanel />);
        expect(screen.getByTitle('Configure Video Agent Settings')).toBeInTheDocument();
      });

      it('should open settings modal when clicked', () => {
        render(<VideoAgentPanel />);
        const settingsButton = screen.getByTitle('Configure Video Agent Settings');
        fireEvent.click(settingsButton);

        expect(screen.getByText('Configure Video Agent')).toBeInTheDocument();
      });
    });

    describe('HeatmapPanel Settings', () => {
      it('should show settings button', () => {
        render(<HeatmapPanel />);
        expect(screen.getByTitle('Configure Heatmap Settings')).toBeInTheDocument();
      });

      it('should open settings modal when clicked', () => {
        render(<HeatmapPanel />);
        const settingsButton = screen.getByTitle('Configure Heatmap Settings');
        fireEvent.click(settingsButton);

        expect(screen.getByText('Configure Deal Heatmap')).toBeInTheDocument();
      });
    });

    describe('PlaybooksPanel Settings', () => {
      it('should show settings button', () => {
        render(<PlaybooksPanel />);
        expect(screen.getByTitle('Configure Playbooks Settings')).toBeInTheDocument();
      });

      it('should open settings modal when clicked', () => {
        render(<PlaybooksPanel />);
        const settingsButton = screen.getByTitle('Configure Playbooks Settings');
        fireEvent.click(settingsButton);

        expect(screen.getByText('Configure Playbooks AI')).toBeInTheDocument();
      });
    });
  });

  describe('End-to-End Integration', () => {
    it('should allow complete SDR agent configuration workflow', async () => {
      insertCampaign.mockResolvedValue({ data: { id: 'template-1' }, error: null });

      // Start with VoiceAgentPanel
      render(<VoiceAgentPanel />);
      fireEvent.click(screen.getByTitle('Configure Voice Agent Settings'));
      expect(screen.getByText('Configure Voice Agent')).toBeInTheDocument();

      // Change campaign length from the default (5 touches for agents without their own defaults)
      const campaignLengthSelect = screen.getByDisplayValue('Five Touch (5 messages)');
      fireEvent.change(campaignLengthSelect, { target: { value: '3' } });
      expect(screen.getByDisplayValue('Triple Touch (3 messages)')).toBeInTheDocument();

      // Open Campaign Builder
      fireEvent.click(screen.getByText('Campaign Builder'));
      expect(screen.getByText('Campaign Builder - Voice Agent')).toBeInTheDocument();

      // Add a step and save the template
      fireEvent.click(screen.getByText('Add Campaign Step'));
      fireEvent.change(screen.getByPlaceholderText('My Custom Campaign'), { target: { value: 'My Campaign' } });
      fireEvent.click(screen.getByText('Save Template'));

      // a successful save closes the builder and returns to the configurator
      await waitFor(() => expect(screen.queryByText('Campaign Builder - Voice Agent')).not.toBeInTheDocument());
      expect(insertCampaign).toHaveBeenCalledWith(expect.objectContaining({
        name: 'My Campaign',
        agent_id: 'voice-agent',
        total_steps: 2,
        settings: expect.objectContaining({ campaignLength: 3 }) // the unsaved configurator values travel with the campaign
      }));
      expect(screen.getByText('Configure Voice Agent')).toBeInTheDocument();
    });

    it('should show the real error when the voice agent request fails', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      render(<VoiceAgentPanel />);

      fireEvent.change(screen.getByPlaceholderText('Enter contact UUID'), { target: { value: 'contact-123' } });
      fireEvent.change(screen.getByPlaceholderText(/Hi \{\{name\}\}, just wanted to quickly walk you through/), { target: { value: 'Test script' } });
      fireEvent.click(screen.getByText('Generate Voice Message'));

      expect(await screen.findByText(`⚠️ ${NETWORK_ERROR_TEXT}`)).toBeInTheDocument();
    });
  });

  describe('Performance and Accessibility', () => {
    it('should be keyboard accessible', () => {
      render(<VoiceAgentPanel />);
      const settingsButton = screen.getByTitle('Configure Voice Agent Settings');

      // Should be focusable
      settingsButton.focus();
      expect(document.activeElement).toBe(settingsButton);
    });

    it('should handle rapid interactions without breaking', () => {
      render(<VoiceAgentPanel />);

      const settingsButton = screen.getByTitle('Configure Voice Agent Settings');

      // Rapid clicks should not break
      fireEvent.click(settingsButton);
      fireEvent.click(settingsButton);
      fireEvent.click(settingsButton);

      expect(screen.getByText('Configure Voice Agent')).toBeInTheDocument();
    });

    it('should discard unsaved changes when the modal is cancelled', () => {
      render(<VoiceAgentPanel />);

      const settingsButton = screen.getByTitle('Configure Voice Agent Settings');
      fireEvent.click(settingsButton);

      fireEvent.change(screen.getByDisplayValue('Five Touch (5 messages)'), { target: { value: '7' } });
      expect(screen.getByDisplayValue('Extended (7 messages)')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Cancel'));
      expect(screen.queryByText('Configure Voice Agent')).not.toBeInTheDocument();

      // reopening shows the defaults again: nothing was saved
      fireEvent.click(settingsButton);
      expect(screen.getByDisplayValue('Five Touch (5 messages)')).toBeInTheDocument();
    });
  });

  describe('Error Boundaries and Edge Cases', () => {
    it('should handle missing user preferences gracefully', async () => {
      const { SDRPreferencesService } = await import('../services/sdrPreferencesService');
      vi.mocked(SDRPreferencesService.loadUserPreferences).mockResolvedValue(null);

      render(<VoiceAgentPanel />);

      const settingsButton = screen.getByTitle('Configure Voice Agent Settings');
      fireEvent.click(settingsButton);

      // Should show default values
      expect(screen.getByDisplayValue('Five Touch (5 messages)')).toBeInTheDocument(); // default campaign length
    });

    it('should handle malformed campaign sequences', () => {
      const invalidSequence = [
        { day: 0, type: 'invalid', template: 'test' } // missing required fields
      ];

      render(
        <CampaignBuilder
          agentId="voice-agent"
          agentName="Voice Agent"
          initialSequence={invalidSequence as any}
          onSave={() => {}}
          onPreview={() => {}}
          onClose={() => {}}
        />
      );

      // Should render without crashing
      expect(screen.getByText('Campaign Builder - Voice Agent')).toBeInTheDocument();
    });

    it('should handle network timeouts', async () => {
      mockFetch.mockImplementationOnce(
        () => new Promise(resolve => setTimeout(() => resolve({
          ok: true,
          json: async () => ({ success: true })
        }), 10000)) // 10 second delay
      );

      render(<VoiceAgentPanel />);

      const contactIdInput = screen.getByPlaceholderText('Enter contact UUID');
      const scriptTextarea = screen.getByPlaceholderText(/Hi \{\{name\}\}, just wanted to quickly walk you through/);

      fireEvent.change(contactIdInput, { target: { value: 'contact-123' } });
      fireEvent.change(scriptTextarea, { target: { value: 'Test script' } });

      const generateButton = screen.getByText('Generate Voice Message');
      fireEvent.click(generateButton);

      // Should show loading state
      expect(screen.getByText('Generating Voice...')).toBeInTheDocument();
    });
  });
});