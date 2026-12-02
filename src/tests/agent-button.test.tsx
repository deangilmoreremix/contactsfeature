/**
 * Tests for AgentButton.
 * - Agents without a functionName are resolved through the `get-agents` Netlify catalog (callNetlify) and executed through
 *   the `agent-runner` edge function (invokeEdge).
 * - Agents with a functionName call that Netlify function directly.
 * - Demo contacts are flagged with `demo: true`; failures show the real backend error (never mocked output).
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const callNetlify = vi.fn();
const invokeEdge = vi.fn();

vi.mock('../utils/authedFetch', () => ({
  callNetlify: (...a: unknown[]) => callNetlify(...a),
  invokeEdge: (...a: unknown[]) => invokeEdge(...a),
  errorMessage: (e: unknown, fallback = 'Something went wrong') =>
    e instanceof Error && e.message ? e.message : fallback,
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 'tok', user: { id: 'user-1' } } } }),
    },
  },
}));

vi.mock('../components/ai-sales-intelligence/AgentModal', () => ({
  AgentModal: ({ agent, onExecute, onClose, loading }: any) => (
    <div data-testid="agent-modal">
      <div>Agent: {agent?.name}</div>
      <button onClick={() => onExecute({ message: 'hello' })}>Execute</button>
      <button onClick={onClose}>Close</button>
      {loading && <div>Modal loading</div>}
    </div>
  ),
}));

const catalog = {
  agents: [
    { id: 'ai-sdr-agent', name: 'AI SDR Agent', description: 'Books meetings' },
    { id: 'voice-agent', name: 'Voice Agent', description: 'Voice calls' },
  ],
};

// The catalog request is cached at module level, so load a fresh copy of the component for each test.
async function loadAgentButton() {
  vi.resetModules();
  const mod = await import('../components/ai-sales-intelligence/AgentButton');
  return mod.AgentButton;
}

describe('AgentButton', () => {
  beforeEach(() => {
    callNetlify.mockReset();
    invokeEdge.mockReset();
    callNetlify.mockResolvedValue(catalog);
  });

  describe('catalog loading', () => {
    it('shows a disabled loading button while the catalog is fetched', async () => {
      callNetlify.mockReturnValue(new Promise(() => {}));
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="ai-sdr-agent" />);
      const btn = screen.getByRole('button');
      expect(btn).toBeDisabled();
      expect(btn).toHaveTextContent('Loading...');
    });

    it('resolves the agent name through the get-agents catalog', async () => {
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="ai-sdr-agent" />);
      expect(await screen.findByText('AI SDR Agent')).toBeInTheDocument();
      expect(callNetlify).toHaveBeenCalledWith('get-agents', {});
    });

    it('shows the real error when the catalog request fails', async () => {
      callNetlify.mockRejectedValue(new Error('Please sign in to use AI features.'));
      const AgentButton = await loadAgentButton();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      render(<AgentButton agentId="ai-sdr-agent" />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load agent: Please sign in to use AI features.');
    });

    it('reports an unknown agent id instead of inventing an agent', async () => {
      const AgentButton = await loadAgentButton();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      render(<AgentButton agentId="no-such-agent" />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Agent "no-such-agent" was not found');
    });

    it('does not hit the catalog when a functionName is supplied', async () => {
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="x" functionName="agent-cold-email" />);
      expect(await screen.findByText('agent-cold-email')).toBeInTheDocument();
      expect(callNetlify).not.toHaveBeenCalled();
    });
  });

  describe('rendering', () => {
    it('renders custom children instead of the agent name', async () => {
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="ai-sdr-agent">Run SDR</AgentButton>);
      expect(await screen.findByText('Run SDR')).toBeInTheDocument();
    });

    it('picks an icon from the agent name', async () => {
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="voice-agent" />);
      const btn = await screen.findByRole('button', { name: /Voice Agent/ });
      expect(btn).toHaveTextContent('🎤');
    });
  });

  describe('modal', () => {
    it('opens the modal on click and closes it again', async () => {
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="ai-sdr-agent" />);
      fireEvent.click(await screen.findByRole('button', { name: /AI SDR Agent/ }));
      expect(screen.getByTestId('agent-modal')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Close'));
      expect(screen.queryByTestId('agent-modal')).not.toBeInTheDocument();
    });
  });

  describe('execution via agent-runner', () => {
    const result = { success: true, response: { output_text: 'Draft ready' }, run: { execution_time_ms: 42 } };

    async function run(props: Record<string, unknown> = {}) {
      const AgentButton = await loadAgentButton();
      const onSuccess = vi.fn();
      const onError = vi.fn();
      render(<AgentButton agentId="ai-sdr-agent" onSuccess={onSuccess} onError={onError} {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: /AI SDR Agent/ }));
      fireEvent.click(screen.getByText('Execute'));
      return { onSuccess, onError };
    }

    it('invokes the agent-runner edge function with the session user, contact and deal', async () => {
      invokeEdge.mockResolvedValue(result);
      const { onSuccess } = await run({ contactId: 'c1', dealId: 'd1' });
      await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(result));
      expect(invokeEdge).toHaveBeenCalledWith('agent-runner', {
        agentId: 'ai-sdr-agent',
        userId: 'user-1',
        contactId: 'c1',
        dealId: 'd1',
        input: { message: 'hello' },
      });
    });

    it('flags demo contacts so the backend returns demo output', async () => {
      invokeEdge.mockResolvedValue({ ...result, demo: true });
      await run({ contactId: 'demo-1', demo: true });
      await waitFor(() => expect(invokeEdge).toHaveBeenCalled());
      expect(invokeEdge.mock.calls[0][1]).toMatchObject({ demo: true });
      expect(await screen.findByText(/completed \(demo data\)/)).toBeInTheDocument();
    });

    it('shows the agent output and execution time on success', async () => {
      invokeEdge.mockResolvedValue(result);
      await run();
      expect(await screen.findByText('Draft ready')).toBeInTheDocument();
      expect(screen.getByText('Took 42 ms')).toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Dismiss'));
      expect(screen.queryByText('Draft ready')).not.toBeInTheDocument();
    });

    it('surfaces the real backend error and calls onError', async () => {
      invokeEdge.mockRejectedValue(new Error('Daily AI quota exceeded'));
      const { onError, onSuccess } = await run();
      expect(await screen.findByText('Daily AI quota exceeded')).toBeInTheDocument();
      expect(screen.getByText('AI SDR Agent failed')).toBeInTheDocument();
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Daily AI quota exceeded' }));
      expect(onSuccess).not.toHaveBeenCalled();
    });
  });

  describe('execution via functionName', () => {
    it('calls the named Netlify function directly with ids and input', async () => {
      callNetlify.mockResolvedValue({ success: true, response: { output_text: 'Email draft' } });
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="x" functionName="agent-cold-email" contactId="c1" />);
      fireEvent.click(await screen.findByRole('button', { name: /agent-cold-email/ }));
      fireEvent.click(screen.getByText('Execute'));
      expect(await screen.findByText('Email draft')).toBeInTheDocument();
      expect(callNetlify).toHaveBeenCalledWith('agent-cold-email', { contactId: 'c1', input: { message: 'hello' } });
      expect(invokeEdge).not.toHaveBeenCalled();
    });

    it('shows the failure of the named function', async () => {
      callNetlify.mockRejectedValue(new Error('Backend not deployed'));
      const AgentButton = await loadAgentButton();
      render(<AgentButton agentId="x" functionName="agent-cold-email" />);
      fireEvent.click(await screen.findByRole('button', { name: /agent-cold-email/ }));
      fireEvent.click(screen.getByText('Execute'));
      expect(await screen.findByText('Backend not deployed')).toBeInTheDocument();
    });
  });
});
