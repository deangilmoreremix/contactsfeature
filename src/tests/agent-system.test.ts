/**
 * SmartCRM agent system: built-in agent catalog and the Netlify tool adapter.
 * (Agent execution itself is covered in agent-framework.test.ts; database-backed agent metadata is mocked there.)
 */

import { describe, it, expect } from 'vitest';
import { netlifyAdapter } from '../services/netlifyAdapter';
import { loadCjs } from './backend-agents-settings-helpers';

describe('SmartCRM Agent System', () => {
  describe('Built-in agent catalog', () => {
    const { BUILTIN_AGENTS } = loadCjs('_agentCatalog.js') as { BUILTIN_AGENTS: Array<{ id: string; name: string; description: string }> };

    it('defines the nine built-in agents with unique ids', () => {
      expect(BUILTIN_AGENTS).toHaveLength(9);
      expect(new Set(BUILTIN_AGENTS.map((a) => a.id)).size).toBe(9);
    });

    it.each([
      'ai-sdr-agent', 'ai-dialer-agent', 'ai-journeys-agent', 'signals-agent', 'lead-db-agent',
      'crm-ops-agent', 'meetings-agent', 'ai-ae-agent', 'agent-builder',
    ])('includes %s with a name and description', (id) => {
      const agent = BUILTIN_AGENTS.find((a) => a.id === id);
      expect(agent).toBeDefined();
      expect(agent!.name.length).toBeGreaterThan(0);
      expect(agent!.description.length).toBeGreaterThan(0);
    });
  });

  describe('Netlify Adapter', () => {
    it('should validate function calls', () => {
      const validation = netlifyAdapter.validateFunctionCall('email-composer', {
        contact: { name: 'John Doe' },
        purpose: 'introduction'
      });

      expect(validation.valid).toBe(true);
      expect(validation.errors).toHaveLength(0);
    });

    it('should reject invalid function calls', () => {
      const validation = netlifyAdapter.validateFunctionCall('email-composer', {});

      expect(validation.valid).toBe(false);
      expect(validation.errors).toContain('Missing required parameter: contact');
    });

    it('should get function metadata', () => {
      const metadata = netlifyAdapter.getFunctionMetadata('email-composer');

      expect(metadata).toBeDefined();
      expect(metadata?.name).toBe('email-composer');
      expect(metadata?.parameters.required).toContain('contact');
    });
  });

  describe('Tool Integration', () => {
    it('should integrate with Gemini image generation', async () => {
      const metadata = netlifyAdapter.getFunctionMetadata('generate-demo-visuals');

      expect(metadata).toBeDefined();
      expect(metadata?.parameters.properties['prompt']).toBeDefined();
      expect(metadata?.parameters.properties['contact_id']).toBeDefined();
    });

    it('should integrate with email composer', async () => {
      const metadata = netlifyAdapter.getFunctionMetadata('email-composer');

      expect(metadata).toBeDefined();
      expect(metadata?.parameters.properties['contact']).toBeDefined();
      expect(metadata?.parameters.properties['generate_images']).toBeDefined();
    });
  });
});

/**
 * Example Agent Run JSON
 */
export const exampleAgentRun = {
  agentId: "ai-sdr-agent",
  contactId: "contact-123",
  dealId: "deal-456",
  userId: "user-789",
  input: {
    campaign_type: "cold_outreach"
  },
  instructions: "Focus on personalized value proposition"
};

/**
 * Example Tool Call JSON
 */
export const exampleToolCall = {
  id: "call_123",
  type: "function",
  function: {
    name: "email-composer",
    arguments: JSON.stringify({
      contact: {
        name: "John Doe",
        email: "john@company.com",
        title: "CTO",
        company: "TechCorp"
      },
      purpose: "introduction",
      generate_images: true
    })
  }
};

/**
 * Example Agent Response JSON
 */
export const exampleAgentResponse = {
  id: "response_123",
  agent_id: "ai-sdr-agent",
  output_text: "I've analyzed the contact and created a personalized outreach sequence...",
  tool_calls: [exampleToolCall],
  usage: {
    input_tokens: 150,
    output_tokens: 300,
    total_tokens: 450
  },
  metadata: {
    generated_images: 2,
    email_drafts: 1,
    confidence_score: 85
  }
};