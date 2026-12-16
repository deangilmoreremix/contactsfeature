import React, { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { AgentConfig, AgentExecutionResult } from '../../types/agent';
import { ModernButton } from '../ui/ModernButton';
import { AgentModal } from './AgentModal';
import { Loader2, Sparkles, AlertCircle, CheckCircle } from 'lucide-react';
import { authedFetch } from '../../utils/authedFetch';

interface AgentButtonProps {
  agentId: string;
  functionName?: string;
  contactId?: string;
  dealId?: string;
  variant?: 'primary' | 'outline' | 'glass' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  onSuccess?: (result: AgentExecutionResult) => void;
  onError?: (error: Error) => void;
  children?: React.ReactNode;
}

export const AgentButton: React.FC<AgentButtonProps> = ({
  agentId,
  functionName,
  contactId,
  dealId,
  variant = 'outline',
  size = 'sm',
  className = '',
  onSuccess,
  onError,
  children
}) => {
  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [executionResult, setExecutionResult] = useState<AgentExecutionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Netlify function behind each agent id when no explicit functionName is given
  const AGENT_FUNCTIONS: Record<string, string> = {
    'ai-ae-agent': 'run-ae-agent',
    'ai-journeys-agent': 'lead-nurturing'
  };
  const activeFunctionName = functionName || AGENT_FUNCTIONS[agentId] || agentId;
  // Readable label used when there is no agent_metadata row for this id
  const fallbackAgent = { id: agentId, name: agentId.replace(/-agent$/, '').replace(/-/g, ' ') } as AgentConfig;

  // Load agent metadata when component mounts (only if no functionName)
  React.useEffect(() => {
    if (functionName) {
      // Skip database lookup if we have a direct function name
      setAgent({ id: agentId, name: activeFunctionName } as AgentConfig);
    } else {
      loadAgentMetadata();
    }
  }, [agentId, functionName]);

  const loadAgentMetadata = async () => {
    try {
      const { data, error } = await supabase
        .from('agent_metadata')
        .select('*')
        .eq('id', agentId)
        .maybeSingle();

      if (error) throw error;
      // No metadata row (or an unexpected shape): the button still works, labelled from the id
      setAgent(data && typeof (data as AgentConfig).name === 'string' ? (data as AgentConfig) : fallbackAgent);
    } catch (err) {
      console.error('Failed to load agent metadata:', err);
      setAgent(fallbackAgent);
    }
  };

  const handleExecuteAgent = async (input?: Record<string, any>) => {
    if (!agent) return;

    setLoading(true);
    setError(null);
    setExecutionResult(null);

    try {
      let result: AgentExecutionResult;

      if (activeFunctionName) {
        // Call Netlify function directly
        const response = await authedFetch(`/.netlify/functions/${activeFunctionName}`, {
          method: 'POST',
          body: JSON.stringify({
            // Netlify agent functions read their options from the top level of the body
            ...(input || {}),
            ...(contactId && { contactId }),
            ...(dealId && { dealId })
          })
        });

        if (!response.ok) {
          throw new Error(`Function ${activeFunctionName} failed: ${response.statusText}`);
        }

        result = await response.json();
      } else {
        // The database-driven `agent-runner` edge function is not deployed in this
        // project, so fail loudly instead of calling an endpoint that 404s.
        throw new Error('This agent has no function configured. Pass a functionName to AgentButton.');
      }

      setExecutionResult(result);
      onSuccess?.(result);

    } catch (err) {
      const error = err instanceof Error ? err : new Error('Agent execution failed');
      setError(error.message);
      onError?.(error);
    } finally {
      setLoading(false);
      setShowModal(false);
    }
  };

  const getAgentIcon = (agentName: string) => {
    const name = agentName.toLowerCase();
    if (name.includes('sdr')) return '🎯';
    if (name.includes('dialer')) return '📞';
    if (name.includes('signals')) return '📊';
    if (name.includes('lead')) return '👥';
    if (name.includes('meetings')) return '📅';
    if (name.includes('journeys')) return '🚀';
    if (name.includes('crm')) return '⚙️';
    if (name.includes('ae')) return '💼';
    if (name.includes('builder')) return '🔧';
    if (name.includes('voice')) return '🎤';
    if (name.includes('social')) return '💬';
    return '🤖';
  };

  if (!agent) {
    return (
      <ModernButton
        variant={variant}
        size={size}
        className={className}
        disabled
      >
        <Loader2 className="w-4 h-4 animate-spin mr-2" />
        Loading...
      </ModernButton>
    );
  }

  return (
    <>
      <ModernButton
        variant={variant}
        size={size}
        className={className}
        onClick={() => setShowModal(true)}
        disabled={loading}
      >
        {loading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin mr-2" />
            Running...
          </>
        ) : (
          <>
            <span className="mr-2">{getAgentIcon(agent.name)}</span>
            {children || agent.name}
            <Sparkles className="w-3 h-3 ml-1 text-yellow-400" />
          </>
        )}
      </ModernButton>

      {showModal && (
        <AgentModal
          agent={agent}
          onExecute={handleExecuteAgent}
          onClose={() => setShowModal(false)}
          loading={loading}
        />
      )}

      {/* Success/Error Feedback */}
      {executionResult && (
        <div className="fixed bottom-4 right-4 bg-green-50 border border-green-200 rounded-lg p-4 max-w-sm shadow-lg z-50">
          <div className="flex items-center">
            <CheckCircle className="w-5 h-5 text-green-600 mr-2" />
            <div>
              <div className="font-medium text-green-900">{agent.name} completed</div>
              <div className="text-sm text-green-700">
                Execution time: {executionResult.response?.usage?.total_tokens || 0} tokens
              </div>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="fixed bottom-4 right-4 bg-red-50 border border-red-200 rounded-lg p-4 max-w-sm shadow-lg z-50">
          <div className="flex items-center">
            <AlertCircle className="w-5 h-5 text-red-600 mr-2" />
            <div>
              <div className="font-medium text-red-900">{agent.name} failed</div>
              <div className="text-sm text-red-700">{error}</div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};