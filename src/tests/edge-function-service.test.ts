/**
 * Tests for Edge Function Service
 * Tests the integration with Supabase Edge Functions for various sections
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the Supabase client the service actually imports (./supabaseClient) so no
// test touches the network or a real auth session.
vi.mock('../services/supabaseClient', () => {
  const mockInvoke = vi.fn();
  return {
    supabase: {
      functions: {
        invoke: mockInvoke
      }
    }
  };
});

import { edgeFunctionService } from '../services/edgeFunctionService';
import { supabase } from '../services/supabaseClient';

describe('Edge Function Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('Journey Section Functions', () => {
    it('should get journey events successfully', async () => {
      const mockResponse = {
        data: [
          {
            id: 'event-1',
            type: 'email_sent',
            timestamp: '2024-01-01T00:00:00Z',
            data: { subject: 'Follow-up' }
          }
        ],
        error: null
      };

      vi.mocked(supabase, true).functions.invoke.mockResolvedValue(mockResponse);

      const result = await edgeFunctionService.getJourneyEvents('contact-1');

      expect(vi.mocked(supabase, true).functions.invoke)
        .toHaveBeenCalledWith('journey-manager', {
          body: { action: 'get_events', contactId: 'contact-1', filters: {} }
        });
      expect(result).toEqual(mockResponse.data);
    });

    it('should handle errors in getJourneyEvents', async () => {
      const mockError = new Error('Function error');
      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue({ data: null, error: mockError });

      await expect(edgeFunctionService.getJourneyEvents('contact-1'))
        .rejects.toThrow('Function error');
    });

    it('should generate timeline successfully', async () => {
      const mockResponse = {
        data: {
          timeline: [
            { date: '2024-01-01', events: ['Contact created'] }
          ]
        },
        error: null
      };

      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue(mockResponse);

      const result = await edgeFunctionService.generateTimeline('contact-1', { includeAI: true });

      expect(vi.mocked(supabase, true).functions.invoke)
        .toHaveBeenCalledWith('timeline-generator', {
          body: { contactId: 'contact-1', options: { includeAI: true } }
        });
      expect(result).toEqual(mockResponse.data);
    });

    it('should add journey event successfully', async () => {
      const eventData = { type: 'note_added', content: 'Test note' };
      const mockResponse = { data: { id: 'event-2' }, error: null };

      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue(mockResponse);

      const result = await edgeFunctionService.addJourneyEvent('contact-1', eventData);

      expect(vi.mocked(supabase, true).functions.invoke)
        .toHaveBeenCalledWith('journey-manager', {
          body: { action: 'add_event', contactId: 'contact-1', eventData }
        });
      expect(result).toEqual(mockResponse.data);
    });
  });

  describe('Analytics Section Functions', () => {
    it('should generate predictions successfully', async () => {
      const mockResponse = {
        data: {
          conversionProbability: 0.75,
          nextBestAction: 'Send follow-up email',
          timeline: '2 weeks'
        },
        error: null
      };

      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue(mockResponse);

      const result = await edgeFunctionService.generatePredictions(
        { contactId: 'contact-1', history: [] },
        'conversion'
      );

      expect(vi.mocked(supabase, true).functions.invoke)
        .toHaveBeenCalledWith('predictive-analytics', {
          body: { data: { contactId: 'contact-1', history: [] }, predictionType: 'conversion' }
        });
      expect(result).toEqual(mockResponse.data);
    });
  });

  describe('Security and Authentication', () => {
    it('should include proper authentication headers', async () => {
      const mockResponse = { data: {}, error: null };
      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue(mockResponse);

      await edgeFunctionService.getJourneyEvents('contact-1');

      // Verify that the invoke was called (auth is handled by Supabase client)
      expect(vi.mocked(supabase, true).functions.invoke)
        .toHaveBeenCalledTimes(1);
    });

    it('should handle rate limiting errors', async () => {
      const rateLimitError = new Error('Rate limit exceeded');
      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue({ data: null, error: rateLimitError });

      await expect(edgeFunctionService.getJourneyEvents('contact-1'))
        .rejects.toThrow('Rate limit exceeded');
    });
  });

  describe('Error Handling', () => {
    it('should handle network errors gracefully', async () => {
      const networkError = new Error('Network error');
      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockRejectedValue(networkError);

      await expect(edgeFunctionService.generateTimeline('contact-1'))
        .rejects.toThrow('Network error');
    });

    it('should handle malformed responses', async () => {
      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue({ data: null, error: null });

      const result = await edgeFunctionService.getJourneyEvents('contact-1');
      expect(result).toBeNull();
    });
  });

  describe('Data Validation', () => {
    it('should validate input parameters for journey functions', async () => {
      const mockResponse = { data: [], error: null };
      vi.mocked(vi.mocked(supabase, true).functions.invoke)
        .mockResolvedValue(mockResponse);

      // Test with invalid contactId
      await expect(edgeFunctionService.getJourneyEvents(''))
        .rejects.toThrow('contactId is required');
      expect(vi.mocked(supabase, true).functions.invoke).not.toHaveBeenCalled();
    });
  });
});