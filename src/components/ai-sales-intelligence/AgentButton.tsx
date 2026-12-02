import React, { useState } from 'react';
import { supabase } from '../../lib/supabase';
import { callNetlify, invokeEdge, errorMessage } from '../../utils/authedFetch';
import { AgentConfig, AgentExecutionRequest, AgentExecutionResult } from '../../types/agent';
import { ModernButton } from '../ui/ModernButton';
import { AgentModal } from './AgentModal';
import { Loader2, Sparkles, AlertCircle, CheckCircle } from 'lucide-react';

type CatalogAgent = { id: string; name: string; description?: string };
// Several buttons mount together (e.g. ContactAIToolbar); share one catalog request and retry after a failure.
let catalogRequest: Promise<CatalogAgent[]> | null = null;
function loadAgentCatalog(): Promise<CatalogAgent[]> {
  if (!catalogRequest) {
    catalogRequest = callNetlify<{ agents?: CatalogAgent[] }>('get-agents', {})
      .then((res) => res.agents || [])
      .catch((err) => {
        catalogRequest = null;
        throw err;
      });
  }
  return catalogRequest;
}

interface AgentButtonProps {
  agentId: string;
  functionName?: string;
  contactId?: string;
  dealId?: string;
  /** Demo contact/deal: ask the backend for its demo output. */
  demo?: boolean;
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
  demo = false,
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
      setAgent({ id: agentId, name: activeFunctionName } as AgentConfig);
    } else {
      loadAgentMetadata();
    }
  }, [agentId, functionName]);

  const loadAgentMetadata = async () => {
    try {
      // Built-in agents (ai-sdr-agent, ...) are not rows in agent_metadata, so resolve through the catalog function,
      // which merges the built-in list with agent_metadata rows (by id).
      const agents = await loadAgentCatalog();
      const found = (agents || []).find((a) => a.id === agentId);
      if (!found) throw new Error(`Agent "${agentId}" was not found`);
      setAgent({ id: found.id, name: found.name, description: found.description || '' } as AgentConfig);
    } catch (err) {
      console.error('Failed to load agent metadata:', err);
      setError(`Failed to load agent: ${errorMessage(err, 'unknown error')}`);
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
        // Call Netlify function directly (authenticated with the user's session token)
        result = await callNetlify<AgentExecutionResult>(functionName, {
          ...(contactId && { contactId }),
          ...(dealId && { dealId }),
          ...(demo && { demo: true }),
          ...(input && { input })
        });
      } else {
        // Use agent-runner (database lookup); the edge function derives the user from the session token
        const { data: { session } } = await supabase.auth.getSession();
        const request: AgentExecutionRequest = {
          agentId,
          userId: session?.user?.id ?? '',
          ...(contactId && { contactId }),
          ...(dealId && { dealId }),
          ...(demo && { demo: true }),
          ...(input && { input })
        } as AgentExecutionRequest;

        result = await invokeEdge<AgentExecutionResult>('agent-runner', request as unknown as Record<string, unknown>);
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

  if (!agent && error) {
    return (
      <div role="alert" className="inline-flex items-center gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-2 py-1">
        <AlertCircle className="w-4 h-4" />
        {error}
      </div>
    );
  }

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
          <div className="flex items-start">
            <CheckCircle className="w-5 h-5 text-green-600 mr-2 mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-green-900">
                {agent.name} completed{(executionResult as any).demo ? ' (demo data)' : ''}
              </div>
              {executionResult.response?.output_text && (
                <div className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap text-sm text-green-800">
                  {executionResult.response.output_text}
                </div>
              )}
              <div className="mt-1 text-xs text-green-700">
                {executionResult.run?.execution_time_ms != null ? `Took ${executionResult.run.execution_time_ms} ms` : ''}
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss"
              className="ml-2 text-green-700 hover:text-green-900"
              onClick={() => setExecutionResult(null)}
            >
              ×
            </button>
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