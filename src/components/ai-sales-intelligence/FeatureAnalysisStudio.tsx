import React, { useState } from 'react';
import { invokeEdge, errorMessage } from '../../utils/authedFetch';
import { downloadTextFile, slugify } from './exportUtils';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { AlertCircle, Zap, Search, Eye, TrendingUp, Target, BarChart3 } from 'lucide-react';

interface FeatureAnalysis {
  productName: string;
  analysis: {
    summary: string;
    keyFeatures: Array<{
      name: string;
      description: string;
      competitiveAdvantage: string;
      marketPosition: string;
      adoptionRate: number;
    }>;
    competitiveLandscape: {
      directCompetitors: Array<{
        name: string;
        strengths: string[];
        weaknesses: string[];
        marketShare: number | null;
        positioning?: string;
      }>;
      indirectCompetitors: string[];
      marketGaps: string[];
    };
    marketInsights: {
      totalAddressableMarket: string;
      serviceableAvailableMarket: string;
      serviceableObtainableMarket: string;
      growthRate: number | null;
      keyTrends: string[];
    };
    recommendations: Array<{
      type: 'feature' | 'pricing' | 'positioning' | 'go_to_market';
      priority: 'high' | 'medium' | 'low';
      recommendation: string;
      rationale: string;
      expectedImpact: string;
    }>;
  };
  visualAnalysis?: {
    screenshots: Array<{
      url: string;
      analysis: string;
      keyInsights: string[];
    }>;
    uiUxAssessment: {
      score: number;
      strengths: string[];
      weaknesses: string[];
      recommendations: string[];
    };
  };
}

interface FeatureAnalysisStudioProps {
  onAnalysisComplete?: (analysis: FeatureAnalysis) => void;
  onGenerateReport?: () => void;
  onCompareFeatures?: () => void;
  /** Demo mode: backend returns its heuristic demo analysis instead of a live model run. */
  demo?: boolean;
}

export const FeatureAnalysisStudio: React.FC<FeatureAnalysisStudioProps> = ({
  onAnalysisComplete,
  onGenerateReport,
  onCompareFeatures,
  demo = false
}) => {
  const [analysis, setAnalysis] = useState<FeatureAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [productUrl, setProductUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState<'overview' | 'features' | 'competition' | 'market' | 'recommendations'>('overview');

  /** Maps the feature-analysis edge function's analysis object to the studio's view model. */
  const mapAnalysis = (a: any, fallbackName: string): FeatureAnalysis => {
    const rec = a?.recommendations || {};
    const recommendations: FeatureAnalysis['analysis']['recommendations'] = [
      ...(rec.immediateActions || []).map((r: string) => ({ type: 'go_to_market' as const, priority: 'high' as const, recommendation: r, rationale: 'Immediate action', expectedImpact: 'Near-term' })),
      ...(rec.strategicImprovements || []).map((r: string) => ({ type: 'feature' as const, priority: 'medium' as const, recommendation: r, rationale: 'Strategic improvement', expectedImpact: 'Medium-term' })),
      ...(rec.competitiveResponses || []).map((r: string) => ({ type: 'positioning' as const, priority: 'medium' as const, recommendation: r, rationale: 'Competitive response', expectedImpact: 'Medium-term' })),
      ...(rec.marketOpportunities || []).map((r: string) => ({ type: 'go_to_market' as const, priority: 'low' as const, recommendation: r, rationale: 'Market opportunity', expectedImpact: 'Long-term' })),
    ];
    return {
      productName: a?.productOverview?.name || fallbackName,
      analysis: {
        summary: [a?.productOverview?.coreValueProposition, a?.competitiveAnalysis?.marketPosition].filter(Boolean).join(' '),
        keyFeatures: (a?.featureAnalysis?.coreFeatures || []).map((f: any) => ({
          name: f.feature,
          description: (f.useCases || []).join('; ') || f.category || '',
          competitiveAdvantage: f.competitiveAdvantage || f.differentiation || '',
          marketPosition: f.importance || '',
          adoptionRate: 0,
        })),
        competitiveLandscape: {
          directCompetitors: (a?.competitiveAnalysis?.competitorComparison || []).map((c: any) => ({
            name: c.competitor,
            strengths: c.keyDifferences || [],
            weaknesses: [],
            marketShare: null,
            positioning: c.positioning,
          })),
          indirectCompetitors: [],
          marketGaps: a?.featureAnalysis?.featureGaps || [],
        },
        marketInsights: {
          totalAddressableMarket: 'Not available',
          serviceableAvailableMarket: 'Not available',
          serviceableObtainableMarket: 'Not available',
          growthRate: null,
          keyTrends: [...(a?.featureAnalysis?.innovationOpportunities || []), ...(rec.marketOpportunities || [])],
        },
        recommendations,
      },
    };
  };

  const analyzeProduct = async () => {
    if (!productUrl.trim()) return;

    setLoading(true);
    setError(null);
    try {
      const isUrl = /^(https?:\/\/|www\.)/i.test(productUrl.trim());
      const response = await invokeEdge<any>('feature-analysis', {
        ...(demo ? { demo: true } : {}),
        ...(isUrl && !demo
          ? { productUrl: productUrl.trim() }
          : { productData: { name: productUrl.trim().slice(0, 80), description: productUrl.trim(), category: '', targetMarket: '' } }),
        analysisType: 'comprehensive',
      });

      if (!response?.analysis) {
        throw new Error('The analysis service returned no analysis.');
      }
      const result = mapAnalysis(response.analysis, productUrl.trim());
      setAnalysis(result);
      onAnalysisComplete?.(result);
    } catch (err) {
      console.error('Failed to analyze product:', err);
      setAnalysis(null);
      setError(errorMessage(err, 'Failed to analyze product'));
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateReport = () => {
    if (onGenerateReport) return onGenerateReport();
    if (!analysis) return;
    const a = analysis.analysis;
    const md = [
      `# Feature analysis - ${analysis.productName}`,
      '',
      a.summary,
      '',
      '## Key features',
      ...a.keyFeatures.map(f => `- **${f.name}**: ${f.competitiveAdvantage}`),
      '',
      '## Competitors',
      ...a.competitiveLandscape.directCompetitors.map(c => `- ${c.name}: ${c.strengths.join('; ')}`),
      '',
      '## Recommendations',
      ...a.recommendations.map(r => `- [${r.priority}] ${r.recommendation}`),
    ].join('\n');
    downloadTextFile(`feature-analysis-${slugify(analysis.productName)}.md`, md);
  };

  const handleCompare = () => {
    if (onCompareFeatures) return onCompareFeatures();
    setSelectedTab('competition');
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'high': return 'text-red-600 bg-red-50';
      case 'medium': return 'text-yellow-600 bg-yellow-50';
      case 'low': return 'text-green-600 bg-green-50';
      default: return 'text-gray-600 bg-gray-50';
    }
  };

  const getMarketShareColor = (share: number) => {
    if (share >= 20) return 'text-green-600';
    if (share >= 10) return 'text-yellow-600';
    return 'text-red-600';
  };

  return (
    <GlassCard className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-teal-100 rounded-lg">
            <Search className="w-5 h-5 text-teal-600" />
          </div>
          <div>
            <h2 className="text-xl font-semibold text-gray-900">Feature Analysis Studio</h2>
            <p className="text-sm text-gray-600">AI-powered competitive intelligence and feature analysis</p>
          </div>
        </div>
        <ModernButton
          variant="outline"
          size="sm"
          onClick={analyzeProduct}
          loading={loading}
          disabled={!productUrl.trim()}
        >
          {loading ? 'Analyzing...' : '🔍 Analyze'}
        </ModernButton>
      </div>

      {/* Input Section */}
      <div className="mb-6 space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Product URL or Description
          </label>
          <input
            type="text"
            value={productUrl}
            onChange={(e) => setProductUrl(e.target.value)}
            placeholder="Enter product website URL or detailed description..."
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>

      </div>

      {error && (
        <div role="alert" className="mb-6 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {analysis && (
        <>
          {/* Tab Navigation */}
          <div className="flex gap-1 mb-6 p-1 bg-gray-100 rounded-lg">
            {[
              { id: 'overview', label: 'Overview', icon: BarChart3 },
              { id: 'features', label: 'Features', icon: Target },
              { id: 'competition', label: 'Competition', icon: TrendingUp },
              { id: 'market', label: 'Market', icon: Eye },
              { id: 'recommendations', label: 'Recommendations', icon: Zap }
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setSelectedTab(tab.id as any)}
                className={`flex items-center gap-2 flex-1 px-3 py-2 text-sm font-medium rounded-md transition-all ${
                  selectedTab === tab.id
                    ? 'bg-white text-blue-600 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <tab.icon className="w-4 h-4" />
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            ))}
          </div>

          {/* Tab Content */}
          {selectedTab === 'overview' && (
            <div className="space-y-6">
              <div className="p-4 bg-blue-50 rounded-lg">
                <h3 className="text-lg font-medium text-gray-900 mb-2">
                  {analysis.productName}
                </h3>
                <p className="text-gray-700">{analysis.analysis.summary}</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="text-center p-4 bg-gray-50 rounded-lg">
                  <div className="text-2xl font-bold text-blue-600 mb-1">
                    {analysis.analysis.keyFeatures.length}
                  </div>
                  <div className="text-sm text-gray-600">Key Features</div>
                </div>
                <div className="text-center p-4 bg-gray-50 rounded-lg">
                  <div className="text-2xl font-bold text-green-600 mb-1">
                    {analysis.analysis.competitiveLandscape.directCompetitors.length}
                  </div>
                  <div className="text-sm text-gray-600">Direct Competitors</div>
                </div>
                <div className="text-center p-4 bg-gray-50 rounded-lg">
                  <div className="text-2xl font-bold text-purple-600 mb-1">
                    {analysis.analysis.recommendations.length}
                  </div>
                  <div className="text-sm text-gray-600">Recommendations</div>
                </div>
              </div>
            </div>
          )}

          {selectedTab === 'features' && (
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Key Features Analysis</h3>
              {analysis.analysis.keyFeatures.map((feature, index) => (
                <div key={index} className="p-4 border border-gray-200 rounded-lg">
                  <div className="flex items-start justify-between mb-3">
                    <div>
                      <h4 className="text-md font-medium text-gray-900">{feature.name}</h4>
                      <p className="text-sm text-gray-600 mt-1">{feature.description}</p>
                    </div>
                    <div className="text-right">
                      <div className="text-sm font-medium text-blue-600">
                        {Math.round(feature.adoptionRate * 100)}% adoption
                      </div>
                      <div className="text-xs text-gray-500 capitalize">
                        {feature.marketPosition}
                      </div>
                    </div>
                  </div>
                  <div className="p-3 bg-green-50 rounded-lg">
                    <div className="text-sm text-green-800">
                      <strong>Competitive Advantage:</strong> {feature.competitiveAdvantage}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {selectedTab === 'competition' && (
            <div className="space-y-6">
              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">Direct Competitors</h3>
                <div className="space-y-4">
                  {analysis.analysis.competitiveLandscape.directCompetitors.map((competitor, index) => (
                    <div key={index} className="p-4 border border-gray-200 rounded-lg">
                      <div className="flex items-center justify-between mb-3">
                        <h4 className="text-md font-medium text-gray-900">{competitor.name}</h4>
                        {competitor.marketShare != null ? (
                          <div className={`text-sm font-medium ${getMarketShareColor(competitor.marketShare)}`}>
                            {competitor.marketShare}% market share
                          </div>
                        ) : competitor.positioning ? (
                          <div className="text-sm text-gray-600">{competitor.positioning}</div>
                        ) : null}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <h5 className="text-sm font-medium text-green-700 mb-2">Strengths</h5>
                          <ul className="space-y-1">
                            {competitor.strengths.map((strength, i) => (
                              <li key={i} className="flex items-start gap-2">
                                <span className="text-green-500 mt-1">•</span>
                                <span className="text-sm text-gray-700">{strength}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <h5 className="text-sm font-medium text-red-700 mb-2">Weaknesses</h5>
                          <ul className="space-y-1">
                            {competitor.weaknesses.map((weakness, i) => (
                              <li key={i} className="flex items-start gap-2">
                                <span className="text-red-500 mt-1">•</span>
                                <span className="text-sm text-gray-700">{weakness}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">Market Gaps</h3>
                <div className="p-4 bg-yellow-50 rounded-lg">
                  <ul className="space-y-2">
                    {analysis.analysis.competitiveLandscape.marketGaps.map((gap, index) => (
                      <li key={index} className="flex items-start gap-2">
                        <Target className="w-4 h-4 text-yellow-600 mt-1 flex-shrink-0" />
                        <span className="text-sm text-gray-700">{gap}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {selectedTab === 'market' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="text-center p-4 bg-gray-50 rounded-lg">
                  <div className="text-lg font-bold text-blue-600 mb-1">
                    {analysis.analysis.marketInsights.totalAddressableMarket}
                  </div>
                  <div className="text-sm text-gray-600">Total Addressable Market</div>
                </div>
                <div className="text-center p-4 bg-gray-50 rounded-lg">
                  <div className="text-lg font-bold text-green-600 mb-1">
                    {analysis.analysis.marketInsights.serviceableAvailableMarket}
                  </div>
                  <div className="text-sm text-gray-600">Serviceable Available Market</div>
                </div>
                <div className="text-center p-4 bg-gray-50 rounded-lg">
                  <div className="text-lg font-bold text-purple-600 mb-1">
                    {analysis.analysis.marketInsights.serviceableObtainableMarket}
                  </div>
                  <div className="text-sm text-gray-600">Serviceable Obtainable Market</div>
                </div>
              </div>

              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">Key Market Trends</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {analysis.analysis.marketInsights.keyTrends.map((trend, index) => (
                    <div key={index} className="flex items-start gap-3 p-3 bg-blue-50 rounded-lg">
                      <TrendingUp className="w-5 h-5 text-blue-600 mt-1 flex-shrink-0" />
                      <span className="text-sm text-gray-700">{trend}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {selectedTab === 'recommendations' && (
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Strategic Recommendations</h3>
              {analysis.analysis.recommendations.map((rec, index) => (
                <div key={index} className="p-4 border border-gray-200 rounded-lg">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <div className={`px-2 py-1 rounded-full text-xs font-medium ${getPriorityColor(rec.priority)}`}>
                        {rec.priority}
                      </div>
                      <span className="text-sm font-medium text-gray-900 capitalize">
                        {rec.type.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="text-sm text-gray-600">
                      Expected Impact: {rec.expectedImpact}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-gray-900 font-medium">{rec.recommendation}</div>
                    <div className="text-sm text-gray-600">
                      <strong>Rationale:</strong> {rec.rationale}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3 mt-6">
            <ModernButton
              variant="primary"
              onClick={handleGenerateReport}
              className="flex-1"
            >
              📊 Generate Report
            </ModernButton>
            <ModernButton
              variant="outline"
              onClick={handleCompare}
              className="flex-1"
            >
              ⚖️ Compare Features
            </ModernButton>
          </div>
        </>
      )}

      {!analysis && !loading && (
        <div className="text-center py-12">
          <Search className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">Analyze Product Features</h3>
          <p className="text-gray-600 mb-6">
            Enter a product URL or description to get comprehensive feature analysis, competitive intelligence, and strategic recommendations.
          </p>
        </div>
      )}
    </GlassCard>
  );
};
