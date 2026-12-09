import React, { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { AgentConfig, AgentExecutionRequest, AgentExecutionResult } from '../../types/agent';
import { ModernButton } from '../ui/ModernButton';
import { AgentModal } from './AgentModal';
import { Loader2, Sparkles, AlertCircle, CheckCircle, X } from 'lucide-react';

const HIDDEN_RESULT_KEYS = ['contactId', 'dealId', 'gtmPromptUsed'];

const formatResultLabel = (key: string) =>
  key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());

const renderResultValue = (value: unknown): React.ReactNode => {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) {
    return (
      <ul className="list-disc pl-5 space-y-1">
        {value.map((item, i) => <li key={i}>{renderResultValue(item)}</li>)}
      </ul>
    );
  }
  if (typeof value === 'object') {
    return (
      <div className="space-y-2">
        {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
          <div key={k}>
            <div className="text-xs font-medium text-gray-500">{formatResultLabel(k)}</div>
            {renderResultValue(v)}
          </div>
        ))}
      </div>
    );
  }
  return <span className="whitespace-pre-wrap">{String(value)}</span>;
};

interface AgentButtonProps {
  agentId: string;
  functionName?: string;
  agentName?: string;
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
  agentName,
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

  // Use functionName if provided, otherwise use agentId as function name
  const activeFunctionName = functionName || agentId;

  // Load agent metadata when component mounts (only if no functionName)
  React.useEffect(() => {
    if (functionName) {
      // Skip database lookup if we have a direct function name
      setAgent({ id: agentId, name: agentName || activeFunctionName } as AgentConfig);
    } else {
      loadAgentMetadata();
    }
  }, [agentId, functionName, agentName]);

  const loadAgentMetadata = async () => {
    try {
      const { data, error } = await supabase
        .from('agent_metadata')
        .select('*')
        .eq('id', agentId)
        .single();

      if (error) throw error;
      setAgent(data);
    } catch (err) {
      console.error('Failed to load agent metadata:', err);
      setError('Failed to load agent');
    }
  };

  const handleExecuteAgent = async (input?: Record<string, any>) => {
    if (!agent && !functionName) return;

    setLoading(true);
    setError(null);
    setExecutionResult(null);

    try {
      let result: AgentExecutionResult;

      if (functionName) {
        // Call Netlify function directly
        const response = await fetch(`/.netlify/functions/${functionName}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(contactId && { contactId }),
            ...(dealId && { dealId }),
            ...(input && { input })
          })
        });

        if (!response.ok) {
          throw new Error(`Function ${functionName} failed: ${response.statusText}`);
        }

        result = await response.json();
      } else {
        // Use agent-runner (database lookup)
        const request: AgentExecutionRequest = {
          agentId,
          userId: 'current-user',
          ...(contactId && { contactId }),
          ...(dealId && { dealId }),
          ...(input && { input })
        };

        const response = await supabase.functions.invoke('agent-runner', {
          body: request
        });

        if (response.error) throw new Error(response.error.message);
        result = response.data;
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
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between p-4 border-b border-gray-200">
              <div className="flex items-center">
                <CheckCircle className="w-5 h-5 text-green-600 mr-2" />
                <span className="font-semibold text-gray-900">{agent.name} completed</span>
              </div>
              <button onClick={() => setExecutionResult(null)} className="p-1 hover:bg-gray-100 rounded-lg" aria-label="Close result">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-4 text-sm text-gray-800">
              {Object.entries((executionResult.response as unknown as Record<string, unknown>)?.output_text !== undefined
                ? { output: (executionResult.response as unknown as Record<string, unknown>).output_text }
                : (executionResult as unknown as Record<string, unknown>))
                .filter(([key]) => !HIDDEN_RESULT_KEYS.includes(key))
                .map(([key, value]) => (
                  <div key={key}>
                    <div className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1">{formatResultLabel(key)}</div>
                    {renderResultValue(value)}
                  </div>
                ))}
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