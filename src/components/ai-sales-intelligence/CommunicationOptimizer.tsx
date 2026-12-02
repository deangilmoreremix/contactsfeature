import React, { useState } from 'react';
import { invokeEdge, errorMessage } from '../../utils/authedFetch';
import { analyticsService } from '../../services/analyticsService';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { AlertCircle, Send, TrendingUp, AlertTriangle, CheckCircle, Zap, MessageSquare, Sparkles, Brain, Settings } from 'lucide-react';
import { ResearchThinkingAnimation, useResearchThinking } from '../ui/ResearchThinkingAnimation';
import { ResearchStatusOverlay, useResearchStatus } from '../ui/ResearchStatusOverlay';
import { SDRAgentConfigurator } from '../sdr/SDRAgentConfigurator';

interface CommunicationContext {
  type: 'email' | 'call_script' | 'social_message' | 'proposal_followup';
  recipient: {
    name: string;
    role?: string;
    company?: string;
    relationship: 'new' | 'existing' | 'champion' | 'decision_maker';
  };
  purpose: 'nurture' | 'qualify' | 'close' | 'follow_up' | 're_engage';
  previousInteractions?: number;
}

interface OptimizationResult {
  score: number;
  suggestions: Array<{
    aspect: string;
    score: number;
    feedback: string;
    suggestion: string;
  }>;
  optimizedContent?: {
    subject?: string;
    body?: string;
    callScript?: string;
  };
  performance: {
    openRate?: number;
    responseRate?: number;
    conversionPotential: number;
  };
  insights: string[];
}

interface CommunicationOptimizerProps {
  content: string;
  context: CommunicationContext;
  /** Demo contact: use the sample optimization instead of calling the backend. */
  demo?: boolean;
  onOptimize?: (optimized: OptimizationResult) => void;
  onApplyOptimization?: () => void;
  onViewAnalytics?: () => void;
}

export const CommunicationOptimizer: React.FC<CommunicationOptimizerProps> = ({
  content,
  context,
  demo = false,
  onOptimize,
  onApplyOptimization,
  onViewAnalytics
}) => {
  const [optimization, setOptimization] = useState<OptimizationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedOptimizations, setAppliedOptimizations] = useState<Set<string>>(new Set());
  const [showSettings, setShowSettings] = useState(false);

  // Research state management (matching AIInsightsPanel pattern)
  const researchThinking = useResearchThinking();
  const researchStatus = useResearchStatus();

  const optimizeCommunication = async () => {
    setLoading(true);
    setError(null);
    researchThinking.startResearch('⚡ Optimizing communication with GPT-5...');

    // Start analytics tracking
    const sessionId = analyticsService.startTracking('CommunicationOptimizer', 'optimize', context.recipient.name);

    try {
      researchThinking.moveToAnalyzing('🧠 Analyzing content and context for optimization...');

      // Check if this is mock data (similar to other components)
      const isMockData = demo || context.recipient.name.includes('Demo') || context.recipient.company === 'Demo Company' || context.recipient.name.startsWith('Mock');

      if (isMockData) {
        // For mock contacts, simulate optimization with mock data
        researchThinking.moveToAnalyzing('🔍 Analyzing communication patterns...');

        // Simulate research delay
        await new Promise(resolve => setTimeout(resolve, 1500));

        researchThinking.moveToSynthesizing('📊 Generating optimization recommendations...');

        // Generate mock optimization data
        const mockOptimization: OptimizationResult = {
          score: 78,
          suggestions: [
            {
              aspect: 'Subject Line',
              score: 65,
              feedback: 'Current subject is generic and may not grab attention',
              suggestion: 'Make it more specific and benefit-focused: "How to Increase Your Team\'s Productivity by 40%"'
            },
            {
              aspect: 'Opening',
              score: 82,
              feedback: 'Good personal connection but could be stronger',
              suggestion: 'Start with a specific pain point: "I noticed your team is struggling with..."'
            },
            {
              aspect: 'Value Proposition',
              score: 88,
              feedback: 'Clear value but could be more quantified',
              suggestion: 'Add specific metrics: "Our clients see 40% improvement in..."'
            },
            {
              aspect: 'Call to Action',
              score: 70,
              feedback: 'CTA is present but could be more compelling',
              suggestion: 'Make it more specific: "Schedule a 15-minute demo this week"'
            }
          ],
          optimizedContent: {
            subject: `How ${context.recipient.name} Can Increase Team Productivity by 40%`,
            body: `Hi ${context.recipient.name},

I hope this email finds you well. I noticed from your recent LinkedIn activity that you're focused on improving team productivity at ${context.recipient.company}.

Many of our clients in ${context.recipient.company}'s industry have been struggling with the same challenges. That's why I wanted to share how our platform has helped similar teams achieve:

• 40% increase in productivity
• 60% reduction in manual tasks
• 25% improvement in team satisfaction

Would you be open to a quick 15-minute call this week to discuss how we might help your team achieve similar results?

Best regards,
[Your Name]`
          },
          performance: {
            openRate: 0.28,
            responseRate: 0.12,
            conversionPotential: 0.35
          },
          insights: [
            'Personalization increases open rates by 25%',
            'Benefit-focused subject lines perform 30% better',
            'Including specific metrics builds credibility',
            'Clear next steps improve response rates'
          ]
        };

        setOptimization(mockOptimization);
        onOptimize?.(mockOptimization);
        researchThinking.complete('✅ Mock communication optimized successfully!');

        // End analytics tracking - success
        analyticsService.endTracking(sessionId, true, undefined, 'mock', 'mock');
      } else {
        // Real optimization for non-mock contacts
        const purposeMap: Record<CommunicationContext['purpose'], string> = {
          nurture: 'nurturing',
          qualify: 'qualification',
          close: 'negotiation',
          follow_up: 'follow_up',
          re_engage: 'follow_up',
        };
        const channelMap: Record<CommunicationContext['type'], string> = {
          email: 'email',
          call_script: 'phone',
          social_message: 'linkedin',
          proposal_followup: 'email',
        };
        const draft = content?.trim();
        if (!draft) {
          throw new Error('Enter the message you want to optimize first.');
        }
        const response = await invokeEdge<any>('communication-optimization', {
          recipientProfile: {
            name: context.recipient.name,
            role: context.recipient.role || '',
            company: context.recipient.company || '',
            industry: '',
            seniority: context.recipient.relationship === 'decision_maker' ? 'executive' : 'manager',
            communicationStyle: 'formal',
            preferredChannels: [channelMap[context.type]],
            engagementHistory: [],
          },
          communicationContext: {
            purpose: purposeMap[context.purpose],
            stage: context.recipient.relationship,
            previousInteractions: context.previousInteractions ?? 0,
            urgency: context.purpose === 'close' ? 'high' : 'medium',
            keyMessage: draft.slice(0, 500),
            desiredOutcome: context.purpose.replace('_', ' '),
          },
          contentDraft: context.type === 'call_script'
            ? { callScript: draft }
            : context.type === 'social_message'
              ? { linkedinMessage: draft }
              : { body: draft },
          optimizationPreferences: {
            channels: [channelMap[context.type]],
            maxLength: 2000,
            tone: 'professional',
            includePersonalization: true,
            testVariations: false,
          },
          aiProvider: 'openai',
        });

        researchThinking.moveToSynthesizing('📊 Generating optimization recommendations...');

        const apiData = response?.optimization;
        if (!apiData?.optimizedCommunication) {
          throw new Error('No optimization data received');
        }
        const oc = apiData.optimizedCommunication;
        const pct = (v: unknown) => {
          const n = Number(v);
          if (!Number.isFinite(n)) return 0;
          return Math.max(0, Math.min(100, Math.round(n <= 1 ? n * 100 : n)));
        };
        const suggestions: OptimizationResult['suggestions'] = [];
        if (oc.subjectLine?.optimized) {
          suggestions.push({
            aspect: 'Subject Line',
            score: pct(oc.subjectLine.confidence),
            feedback: oc.subjectLine.original || 'Current subject line',
            suggestion: oc.subjectLine.optimized,
          });
        }
        if (oc.messageContent?.callToAction) {
          suggestions.push({
            aspect: 'Call to Action',
            score: pct(apiData.personalizationStrategy?.relevanceScore),
            feedback: 'Make the next step explicit',
            suggestion: oc.messageContent.callToAction,
          });
        }
        if (oc.optimalTiming?.reasoning) {
          suggestions.push({
            aspect: 'Timing',
            score: pct(oc.performancePrediction?.confidence),
            feedback: `Best days: ${(oc.optimalTiming.bestDays || []).join(', ') || 'n/a'}`,
            suggestion: oc.optimalTiming.reasoning,
          });
        }
        const recommendations: string[] = apiData.analyticsAndInsights?.improvementRecommendations || [];
        recommendations.forEach((rec: string, i: number) => {
          suggestions.push({
            aspect: `Recommendation ${i + 1}`,
            score: pct(oc.performancePrediction?.engagementScore),
            feedback: 'Improvement opportunity',
            suggestion: rec,
          });
        });
        const transformedOptimization: OptimizationResult = {
          score: pct(oc.performancePrediction?.engagementScore),
          suggestions,
          optimizedContent: {
            subject: oc.subjectLine?.optimized,
            body: context.type === 'call_script' ? undefined : oc.messageContent?.optimized,
            callScript: context.type === 'call_script' ? oc.messageContent?.optimized : undefined,
          },
          performance: {
            openRate: oc.performancePrediction?.openRate,
            responseRate: oc.performancePrediction?.responseRate,
            conversionPotential: Number(apiData.analyticsAndInsights?.historicalPerformance?.[0]?.conversionRate) || 0,
          },
          insights: [
            ...(apiData.personalizationStrategy?.contextualElements || []),
            ...(apiData.analyticsAndInsights?.competitorAnalysis?.successfulPatterns || []),
          ].slice(0, 6),
        };

        setOptimization(transformedOptimization);
        onOptimize?.(transformedOptimization);
        researchThinking.complete('✅ Communication optimized successfully!');
        analyticsService.endTracking(sessionId, true, undefined, response.provider, 'gpt-5.2');
      }
    } catch (error) {
      console.error('Failed to optimize communication:', error);
      researchThinking.complete('❌ Failed to optimize communication');
      setError(errorMessage(error, 'Failed to optimize communication'));

      // End analytics tracking - failure
      analyticsService.endTracking(sessionId, false, error instanceof Error ? error.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  };

  const getOptimizationGoals = (context: CommunicationContext) => {
    switch (context.purpose) {
      case 'nurture':
        return ['engagement', 'relationship_building', 'value_demonstration'];
      case 'qualify':
        return ['information_gathering', 'need_identification', 'qualification'];
      case 'close':
        return ['urgency_creation', 'objection_handling', 'commitment'];
      case 'follow_up':
        return ['next_step_creation', 'momentum_maintenance'];
      case 're_engage':
        return ['attention_grabbing', 'value_reminder', 'reconnection'];
      default:
        return ['general_engagement'];
    }
  };

  const getTargetMetrics = (type: string) => {
    switch (type) {
      case 'email':
        return { openRate: 0.25, responseRate: 0.08, clickRate: 0.03 };
      case 'call_script':
        return { connectionRate: 0.60, conversionRate: 0.15 };
      case 'social_message':
        return { engagementRate: 0.08, responseRate: 0.05 };
      default:
        return { engagementRate: 0.10 };
    }
  };

  const [copiedOptimized, setCopiedOptimized] = useState(false);

  // Apply all: notify the parent if it handles it, otherwise copy the optimized message.
  const handleApplyAll = async () => {
    if (onApplyOptimization) {
      onApplyOptimization();
      return;
    }
    const oc = optimization?.optimizedContent;
    const text = [oc?.subject ? `Subject: ${oc.subject}` : '', oc?.body || oc?.callScript || '']
      .filter(Boolean)
      .join('\n\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedOptimized(true);
      setTimeout(() => setCopiedOptimized(false), 2000);
    } catch {
      setError('Could not copy to the clipboard.');
    }
  };

  const applyOptimization = (suggestionId: string) => {
    setAppliedOptimizations(prev => new Set([...prev, suggestionId]));
    onApplyOptimization?.();
  };

  const getScoreColor = (score: number) => {
    if (score >= 90) return 'text-green-600';
    if (score >= 70) return 'text-yellow-600';
    return 'text-red-600';
  };

  const getScoreIcon = (score: number) => {
    if (score >= 90) return <CheckCircle className="w-5 h-5 text-green-600" />;
    if (score >= 70) return <AlertTriangle className="w-5 h-5 text-yellow-600" />;
    return <AlertTriangle className="w-5 h-5 text-red-600" />;
  };

  const getPerformanceIndicator = (metric: string, value: number) => {
    const colors = {
      excellent: 'text-green-600 bg-green-50',
      good: 'text-blue-600 bg-blue-50',
      average: 'text-yellow-600 bg-yellow-50',
      poor: 'text-red-600 bg-red-50'
    };

    let performance = 'average';
    if (value >= 0.8) performance = 'excellent';
    else if (value >= 0.6) performance = 'good';
    else if (value < 0.3) performance = 'poor';

    return colors[performance as keyof typeof colors];
  };

  return (
    <GlassCard className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-purple-100 rounded-lg">
            <Send className="w-5 h-5 text-purple-600" />
          </div>
          <div>
            <h2 className="text-xl font-semibold text-gray-900">Communication Optimizer</h2>
            <p className="text-sm text-gray-600">AI-powered message optimization for maximum impact</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowSettings(true)}
            className="flex items-center gap-1 px-3 py-1.5 text-xs border border-gray-300 rounded-md bg-white text-gray-700 hover:bg-gray-50 hover:border-gray-400 transition-colors"
            title="Configure Communication Optimizer Settings"
          >
            <Settings className="w-3 h-3" />
            Settings
          </button>
          <ModernButton
            variant="outline"
            size="sm"
            onClick={optimizeCommunication}
            loading={loading}
          >
            {loading ? 'Optimizing...' : '⚡ Optimize'}
          </ModernButton>
        </div>
      </div>

      {/* Context Summary */}
      <div className="mb-6 p-4 bg-gray-50 rounded-lg">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
          <div>
            <div className="text-sm text-gray-600">Type</div>
            <div className="text-sm font-medium text-gray-900 capitalize">
              {context.type.replace('_', ' ')}
            </div>
          </div>
          <div>
            <div className="text-sm text-gray-600">Recipient</div>
            <div className="text-sm font-medium text-gray-900">{context.recipient.name}</div>
          </div>
          <div>
            <div className="text-sm text-gray-600">Purpose</div>
            <div className="text-sm font-medium text-gray-900 capitalize">
              {context.purpose.replace('_', ' ')}
            </div>
          </div>
          <div>
            <div className="text-sm text-gray-600">Relationship</div>
            <div className="text-sm font-medium text-gray-900 capitalize">
              {context.recipient.relationship.replace('_', ' ')}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-6 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {optimization && (
        <>
          {/* Overall Score */}
          <div className="text-center mb-6">
            <div className={`text-4xl font-bold mb-2 ${getScoreColor(optimization.score)}`}>
              {optimization.score}/100
            </div>
            <div className="text-sm text-gray-600">Communication Score</div>
            <div className="text-xs text-gray-500 mt-1">
              Potential: {Math.round(optimization.performance.conversionPotential * 100)}% conversion rate
            </div>
          </div>

          {/* Performance Metrics */}
          <div className="mb-6">
            <h3 className="text-lg font-medium text-gray-900 mb-4">Expected Performance</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {optimization.performance.openRate !== undefined && (
                <div className="text-center p-3 bg-gray-50 rounded-lg">
                  <div className={`text-lg font-bold ${getPerformanceIndicator('openRate', optimization.performance.openRate)}`}>
                    {Math.round(optimization.performance.openRate * 100)}%
                  </div>
                  <div className="text-xs text-gray-600">Open Rate</div>
                </div>
              )}
              {optimization.performance.responseRate !== undefined && (
                <div className="text-center p-3 bg-gray-50 rounded-lg">
                  <div className={`text-lg font-bold ${getPerformanceIndicator('responseRate', optimization.performance.responseRate)}`}>
                    {Math.round(optimization.performance.responseRate * 100)}%
                  </div>
                  <div className="text-xs text-gray-600">Response Rate</div>
                </div>
              )}
              <div className="text-center p-3 bg-gray-50 rounded-lg">
                <div className={`text-lg font-bold ${getPerformanceIndicator('conversion', optimization.performance.conversionPotential)}`}>
                  {Math.round(optimization.performance.conversionPotential * 100)}%
                </div>
                <div className="text-xs text-gray-600">Conversion</div>
              </div>
              <div className="text-center p-3 bg-gray-50 rounded-lg">
                <div className="text-lg font-bold text-blue-600">
                  +{Math.round((optimization.score / 100) * 25)}%
                </div>
                <div className="text-xs text-gray-600">Improvement</div>
              </div>
            </div>
          </div>

          {/* Optimization Suggestions */}
          <div className="mb-6">
            <h3 className="text-lg font-medium text-gray-900 mb-4">Optimization Suggestions</h3>
            <div className="space-y-4">
              {optimization.suggestions.map((suggestion, index) => (
                <div key={index} className="p-4 border border-gray-200 rounded-lg">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      {getScoreIcon(suggestion.score)}
                      <div>
                        <h4 className="text-sm font-medium text-gray-900">{suggestion.aspect}</h4>
                        <div className={`text-xs ${getScoreColor(suggestion.score)}`}>
                          Score: {suggestion.score}/100
                        </div>
                      </div>
                    </div>
                    {!appliedOptimizations.has(`suggestion-${index}`) && (
                      <ModernButton
                        variant="outline"
                        size="sm"
                        onClick={() => applyOptimization(`suggestion-${index}`)}
                      >
                        Apply
                      </ModernButton>
                    )}
                    {appliedOptimizations.has(`suggestion-${index}`) && (
                      <div className="flex items-center gap-1 text-green-600">
                        <CheckCircle className="w-4 h-4" />
                        <span className="text-xs">Applied</span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="text-sm text-gray-700">
                      <strong>Current:</strong> {suggestion.feedback}
                    </div>
                    <div className="text-sm text-blue-700">
                      <strong>Suggestion:</strong> {suggestion.suggestion}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* AI Insights */}
          {optimization.insights && optimization.insights.length > 0 && (
            <div className="mb-6">
              <h3 className="text-lg font-medium text-gray-900 mb-4">AI Insights</h3>
              <div className="space-y-3">
                {optimization.insights.map((insight, index) => (
                  <div key={index} className="flex items-start gap-3 p-3 bg-blue-50 rounded-lg">
                    <Zap className="w-4 h-4 text-blue-600 mt-1 flex-shrink-0" />
                    <span className="text-sm text-gray-700">{insight}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Optimized Content Preview */}
          {optimization.optimizedContent && (
            <div className="mb-6">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Optimized Content Preview</h3>
              <div className="space-y-4">
                {optimization.optimizedContent.subject && (
                  <div className="p-3 bg-green-50 rounded-lg">
                    <div className="text-xs text-gray-600 mb-1">Subject Line:</div>
                    <div className="text-sm font-medium text-gray-900">
                      {optimization.optimizedContent.subject}
                    </div>
                  </div>
                )}
                {optimization.optimizedContent.body && (
                  <div className="p-3 bg-blue-50 rounded-lg">
                    <div className="text-xs text-gray-600 mb-1">Message Body:</div>
                    <div className="text-sm text-gray-700 whitespace-pre-line">
                      {optimization.optimizedContent.body}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3">
            <ModernButton
              variant="primary"
              onClick={handleApplyAll}
              className="flex-1"
            >
              {copiedOptimized ? '✅ Copied optimized message' : '✨ Apply Optimizations'}
            </ModernButton>
            {onViewAnalytics && (
              <ModernButton
                variant="outline"
                onClick={onViewAnalytics}
                className="flex-1"
              >
                📊 View Analytics
              </ModernButton>
            )}
          </div>
        </>
      )}

      {!optimization && !loading && (
        <div className="text-center py-12">
          <MessageSquare className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">Optimize Your Communication</h3>
          <p className="text-gray-600 mb-6">
            Get AI-powered suggestions to improve your message effectiveness and increase response rates.
          </p>
          <ModernButton
            variant="primary"
            onClick={optimizeCommunication}
          >
            ⚡ Optimize Message
          </ModernButton>
        </div>
      )}

      {showSettings && (
        <SDRAgentConfigurator
          agentId="communication-optimizer"
          agentName="Communication Optimizer"
          onSave={() => setShowSettings(false)}
          onClose={() => setShowSettings(false)}
        />
      )}
    </GlassCard>
  );
};
