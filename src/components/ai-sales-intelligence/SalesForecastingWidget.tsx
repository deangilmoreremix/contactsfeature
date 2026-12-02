import React, { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { invokeEdge, errorMessage } from '../../utils/authedFetch';
import { demoForecastPipeline } from '../../demo/panelFixtures';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { AlertCircle, TrendingUp, TrendingDown, DollarSign, Target, RefreshCw, BarChart3 } from 'lucide-react';

interface ForecastData {
  accuracy: number;
  pipelineValue: number;
  winProbability: number;
  trends: Array<{
    period: string;
    value: number;
    change: number;
  }>;
  predictions: Array<{
    month: string;
    projected: number;
    confidence: number;
  }>;
  insights: string[];
}

interface SalesForecastingWidgetProps {
  onViewDetails?: () => void;
  onRefresh?: () => void;
  compact?: boolean;
  /** Demo mode: forecast a sample pipeline with the backend's demo output. */
  demo?: boolean;
}

export const SalesForecastingWidget: React.FC<SalesForecastingWidgetProps> = ({
  onViewDetails,
  onRefresh,
  compact = false,
  demo = false
}) => {
  const [forecast, setForecast] = useState<ForecastData | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [noDeals, setNoDeals] = useState(false);

  /** Loads the user's open deals (RLS-scoped) in the backend's pipelineData shape. */
  const loadPipeline = async (): Promise<any[]> => {
    const { data, error: dbError } = await supabase
      .from('deals')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);
    if (dbError) throw new Error(`Could not load deals: ${dbError.message}`);
    const now = Date.now();
    return (data || [])
      .filter((d: any) => !d.status || d.status === 'open')
      .map((d: any) => ({
        id: d.id,
        name: d.title || d.name || d.id,
        value: Number(d.value) || 0,
        stage: d.stage || d.stage_id || 'lead',
        probability: Number(d.probability) || 0,
        age: Math.max(0, Math.round((now - new Date(d.created_at).getTime()) / 86400000)),
        lastActivity: d.updated_at || d.created_at,
        owner: d.assigned_to || d.created_by || '',
        industry: d.industry || '',
        companySize: Number(d.company_size) || 0,
        competitors: d.competitors || [],
        riskFactors: [],
        nextSteps: [],
      }));
  };

  const updateForecast = async () => {
    setLoading(true);
    setError(null);
    setNoDeals(false);
    try {
      const pipelineData = demo ? demoForecastPipeline() : await loadPipeline();
      if (pipelineData.length === 0) {
        setForecast(null);
        setNoDeals(true);
        return;
      }
      const end = new Date();
      end.setMonth(end.getMonth() + 6);

      const response = await invokeEdge<any>('sales-forecasting', {
        ...(demo ? { demo: true } : {}),
        forecastType: 'pipeline',
        pipelineData,
        timeRange: {
          startDate: new Date().toISOString().slice(0, 10),
          endDate: end.toISOString().slice(0, 10),
          granularity: 'monthly'
        },
        confidenceLevel: 0.85
      });

      if (!response?.forecast) {
        throw new Error('The forecast service returned no forecast.');
      }
      setForecast(response.forecast);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Failed to update forecast:', err);
      setForecast(null);
      setError(errorMessage(err, 'Failed to update forecast'));
    } finally {
      setLoading(false);
    }
  };

  // Generate once on mount; further refreshes are user-initiated (each run is a model call).
  useEffect(() => {
    updateForecast();
  }, []);

  const formatCurrency = (value: number): string => {
    if (value >= 1000000) {
      return `$${(value / 1000000).toFixed(1)}M`;
    }
    if (value >= 1000) {
      return `$${(value / 1000).toFixed(0)}K`;
    }
    return `$${value.toFixed(0)}`;
  };

  const getChangeIcon = (change: number) => {
    if (change > 0) return <TrendingUp className="w-4 h-4 text-green-600" />;
    if (change < 0) return <TrendingDown className="w-4 h-4 text-red-600" />;
    return null;
  };

  const getChangeColor = (change: number) => {
    if (change > 0) return 'text-green-600';
    if (change < 0) return 'text-red-600';
    return 'text-gray-600';
  };

  const statusBanner = (
    <>
      {error && (
        <div role="alert" className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {noDeals && !error && (
        <div className="mb-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs text-gray-600">
          No open deals found. Add deals to your pipeline to generate a forecast.
        </div>
      )}
    </>
  );

  if (compact) {
    return (
      <GlassCard className="p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-blue-600" />
            <span className="text-sm font-medium text-gray-900">Sales Forecast</span>
          </div>
          <ModernButton
            variant="ghost"
            size="sm"
            onClick={updateForecast}
            loading={loading}
          >
            <RefreshCw className="w-4 h-4" />
          </ModernButton>
        </div>

        {statusBanner}

        {forecast && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-600">Accuracy</span>
              <span className="text-xs font-medium text-blue-600">{forecast.accuracy}%</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-600">Pipeline</span>
              <span className="text-xs font-medium text-green-600">{formatCurrency(forecast.pipelineValue)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-600">Win Rate</span>
              <span className="text-xs font-medium text-purple-600">{forecast.winProbability}%</span>
            </div>
          </div>
        )}
      </GlassCard>
    );
  }

  return (
    <GlassCard className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-blue-100 rounded-lg">
            <TrendingUp className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h2 className="text-xl font-semibold text-gray-900">Sales Forecasting</h2>
            <p className="text-sm text-gray-600">AI-powered pipeline predictions</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {lastUpdated && (
            <span className="text-xs text-gray-500">
              Updated {lastUpdated.toLocaleTimeString()}
            </span>
          )}
          <ModernButton
            variant="outline"
            size="sm"
            onClick={updateForecast}
            loading={loading}
          >
            <RefreshCw className="w-4 h-4" />
          </ModernButton>
        </div>
      </div>

      {statusBanner}

      {forecast && (
        <>
          {/* Key Metrics */}
          <div className="grid grid-cols-3 gap-4 mb-6">
            <div className="text-center p-4 bg-gradient-to-br from-blue-50 to-blue-100 rounded-lg">
              <div className="text-2xl font-bold text-blue-600 mb-1">
                {forecast.accuracy}%
              </div>
              <div className="text-sm text-gray-600">Forecast Accuracy</div>
            </div>

            <div className="text-center p-4 bg-gradient-to-br from-green-50 to-green-100 rounded-lg">
              <div className="flex items-center justify-center gap-1 mb-1">
                <DollarSign className="w-5 h-5 text-green-600" />
                <span className="text-2xl font-bold text-green-600">
                  {formatCurrency(forecast.pipelineValue)}
                </span>
              </div>
              <div className="text-sm text-gray-600">Pipeline Value</div>
            </div>

            <div className="text-center p-4 bg-gradient-to-br from-purple-50 to-purple-100 rounded-lg">
              <div className="flex items-center justify-center gap-1 mb-1">
                <Target className="w-5 h-5 text-purple-600" />
                <span className="text-2xl font-bold text-purple-600">
                  {forecast.winProbability}%
                </span>
              </div>
              <div className="text-sm text-gray-600">Win Probability</div>
            </div>
          </div>

          {/* Trends */}
          <div className="mb-6">
            <h3 className="text-lg font-medium text-gray-900 mb-4">Forecast Trends</h3>
            <div className="space-y-3">
              {forecast.trends?.slice(0, 3).map((trend, index) => (
                <div key={index} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div className="flex items-center gap-3">
                    {getChangeIcon(trend.change)}
                    <span className="text-sm font-medium text-gray-900">{trend.period}</span>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-medium text-gray-900">
                      {formatCurrency(trend.value)}
                    </div>
                    <div className={`text-xs ${getChangeColor(trend.change)}`}>
                      {trend.change > 0 ? '+' : ''}{trend.change}%
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* AI Insights */}
          {forecast.insights && forecast.insights.length > 0 && (
            <div className="mb-6">
              <h3 className="text-lg font-medium text-gray-900 mb-4">AI Insights</h3>
              <div className="space-y-3">
                {forecast.insights.slice(0, 2).map((insight, index) => (
                  <div key={index} className="flex items-start gap-3 p-3 bg-blue-50 rounded-lg">
                    <span className="text-blue-500 mt-1">💡</span>
                    <span className="text-sm text-gray-700">{insight}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3">
            <ModernButton
              variant="primary"
              onClick={() => onViewDetails?.()}
              disabled={!onViewDetails}
              className="flex-1"
            >
              📊 View Details
            </ModernButton>
            <ModernButton
              variant="outline"
              onClick={onRefresh || updateForecast}
              className="flex-1"
            >
              🔄 Refresh Data
            </ModernButton>
          </div>
        </>
      )}

      {!forecast && !loading && !error && !noDeals && (
        <div className="text-center py-12">
          <BarChart3 className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">No Forecast Data</h3>
          <p className="text-gray-600 mb-6">
            Generate your first AI-powered sales forecast to get insights on pipeline performance and predictions.
          </p>
          <ModernButton
            variant="primary"
            onClick={updateForecast}
          >
            🚀 Generate Forecast
          </ModernButton>
        </div>
      )}
    </GlassCard>
  );
};