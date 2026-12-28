import { aiPredictiveAnalytics } from '../../services/ai-predictive-analytics.service';
import React, { useState, useEffect, useMemo, useCallback, memo } from 'react';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { Contact } from '../../types';
import { supabase } from '../../lib/supabase';
import {
  BarChart3,
  TrendingUp,
  Clock,
  Target,
  Activity,
  AlertTriangle,
  RefreshCw,
  Sparkles,
  Brain,
  Layers,
  CheckCircle
} from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';

interface ContactAnalyticsProps {
  contact: Contact;
}

interface ActivityRecord { type: string | null; created_at: string }
interface JourneyRecord { event_type: string | null; channel: string | null; sentiment: string | null; event_timestamp: string }

interface InteractionRow {
  source: 'activity' | 'journey';
  label: string;
  at: Date;
  sentiment: string | null;
}

const CHANNEL_COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ef4444', '#0077b5', '#6b7280'];
const RANGE_MONTHS: Record<string, number> = { '1m': 1, '3m': 3, '6m': 6, '1y': 12 };

const formatDate = (d: Date) => d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export const ContactAnalytics: React.FC<ContactAnalyticsProps> = memo(({ contact }) => {
   const [timeRange, setTimeRange] = useState('6m');
   const [showPredictive, setShowPredictive] = useState(false);
   const [analyticsData, setAnalyticsData] = useState<any>(null);
   const [loading, setLoading] = useState(false);
   const [dataLoading, setDataLoading] = useState(false);
   const [error, setError] = useState<string | null>(null);
   const [dataError, setDataError] = useState<string | null>(null);
   const [interactions, setInteractions] = useState<InteractionRow[]>([]);

   const loadInteractions = useCallback(async () => {
     if (!contact.id) {
       setInteractions([]);
       return;
     }
     setDataLoading(true);
     setDataError(null);
     try {
       const since = new Date();
       since.setMonth(since.getMonth() - (RANGE_MONTHS[timeRange] ?? 6));
       const sinceIso = since.toISOString();

       const [activitiesRes, journeyRes] = await Promise.all([
         supabase
           .from('cf_activities')
           .select('type, created_at')
           .eq('contact_id', contact.id)
           .gte('created_at', sinceIso)
           .order('created_at', { ascending: false })
           .limit(1000)
           .returns<ActivityRecord[]>(),
         supabase
           .from('contact_journey_events')
           .select('event_type, channel, sentiment, event_timestamp')
           .eq('contact_id', contact.id)
           .eq('is_predicted', false)
           .gte('event_timestamp', sinceIso)
           .order('event_timestamp', { ascending: false })
           .limit(1000)
           .returns<JourneyRecord[]>()
       ]);

       if (activitiesRes.error) throw activitiesRes.error;
       if (journeyRes.error) throw journeyRes.error;

       const rows: InteractionRow[] = [
         ...(activitiesRes.data ?? []).map((a): InteractionRow => ({
           source: 'activity',
           label: a.type ?? 'activity',
           at: new Date(a.created_at),
           sentiment: null
         })),
         ...(journeyRes.data ?? []).map((j): InteractionRow => ({
           source: 'journey',
           label: j.channel ?? j.event_type ?? 'event',
           at: new Date(j.event_timestamp),
           sentiment: j.sentiment
         }))
       ].filter((r) => !Number.isNaN(r.at.getTime()));

       setInteractions(rows);
     } catch (err) {
       console.error('Failed to load contact analytics:', err);
       setDataError(err instanceof Error ? err.message : 'Failed to load analytics data');
       setInteractions([]);
     } finally {
       setDataLoading(false);
     }
   }, [contact.id, timeRange]);

   useEffect(() => {
     void loadInteractions();
   }, [loadInteractions]);

   const stats = useMemo(() => {
     const byMonth = new Map<string, number>();
     const byChannel = new Map<string, number>();
     const sentiments = { positive: 0, neutral: 0, negative: 0 };
     let last: Date | null = null;
     for (const r of interactions) {
       const key = `${r.at.getFullYear()}-${String(r.at.getMonth() + 1).padStart(2, '0')}`;
       byMonth.set(key, (byMonth.get(key) ?? 0) + 1);
       byChannel.set(r.label, (byChannel.get(r.label) ?? 0) + 1);
       if (r.sentiment === 'positive' || r.sentiment === 'neutral' || r.sentiment === 'negative') {
         sentiments[r.sentiment] += 1;
       }
       if (!last || r.at > last) last = r.at;
     }
     const monthly = [...byMonth.entries()]
       .sort(([a], [b]) => a.localeCompare(b))
       .map(([month, count]) => ({ month, count }));
     const channels = [...byChannel.entries()]
       .sort(([, a], [, b]) => b - a)
       .map(([name, value], idx) => ({ name, value, color: CHANNEL_COLORS[idx % CHANNEL_COLORS.length] }));
     const sentimentTotal = sentiments.positive + sentiments.neutral + sentiments.negative;
     return { monthly, channels, sentiments, sentimentTotal, last, total: interactions.length };
   }, [interactions]);

   const handleGeneratePredictions = async () => {
     try {
       setLoading(true);
       setError(null);

       const predictions = await aiPredictiveAnalytics.generatePredictions(contact, ['conversion', 'response_time', 'engagement']);
       if (predictions.length === 0) {
         throw new Error('The AI returned no predictions for this contact.');
       }

       setAnalyticsData((prev: any) => ({ ...prev, predictions }));
       setShowPredictive(true);
     } catch (error) {
       console.error('Failed to generate predictions:', error);
       setError(error instanceof Error ? error.message : 'Failed to generate predictions');
     } finally {
       setLoading(false);
     }
   };

  const timeRanges = [
    { value: '1m', label: 'Last Month' },
    { value: '3m', label: 'Last 3 Months' },
    { value: '6m', label: 'Last 6 Months' },
    { value: '1y', label: 'Last Year' }
  ];

  return (
      <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-2xl font-bold text-gray-900 dark:text-white">Contact Analytics</h3>
          <p className="text-gray-600 dark:text-gray-400">Detailed performance metrics for {contact.name}</p>
        </div>
        <div className="flex items-center space-x-3">
          <select
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {timeRanges.map(range => (
              <option key={range.value} value={range.value}>{range.label}</option>
            ))}
          </select>
          <ModernButton
            variant="outline"
            size="sm"
            className="flex items-center space-x-2"
            onClick={() => void loadInteractions()}
            loading={dataLoading}
          >
            <RefreshCw className="w-4 h-4" />
            <span>Refresh</span>
          </ModernButton>
          <ModernButton
            variant="primary"
            size="sm"
            className="flex items-center space-x-2"
            onClick={handleGeneratePredictions}
            loading={loading}
          >
            <Brain className="w-4 h-4" />
            <span>{loading ? 'Analyzing...' : 'AI Predictions'}</span>
            <Sparkles className="w-3 h-3 text-yellow-300" />
          </ModernButton>
        </div>
      </div>

      {(error || dataError) && (
        <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          {error || dataError}
        </div>
      )}

      {/* Advanced Predictive Analytics Panel */}
      {(showPredictive && analyticsData?.predictions) && (
        <div className="space-y-6">
          {/* Predictions Overview */}
          {analyticsData.predictions && analyticsData.predictions.length > 0 && (
            <GlassCard className="p-6 bg-gradient-to-r from-blue-50 via-purple-50 to-green-50 border-blue-200">
              <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
                <Brain className="w-5 h-5 mr-2 text-purple-600" />
                Predictive Intelligence
                <Sparkles className="w-4 h-4 ml-2 text-yellow-500" />
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {analyticsData.predictions.map((prediction: any, index: number) => (
                  <div key={index} className="p-4 bg-white rounded-lg border border-purple-200 shadow-sm">
                    <div className="flex items-center justify-between mb-3">
                      <h5 className="font-medium text-gray-900 dark:text-white capitalize">
                        {prediction.predictionType?.replace('_', ' ') || 'Prediction'}
                      </h5>
                      <span className="text-xs bg-purple-100 text-purple-800 px-2 py-1 rounded-full">
                        {prediction.confidence || 0}% confident
                      </span>
                    </div>
                    <div className="mb-3">
                      <div className="text-2xl font-bold text-purple-600">
                        {prediction.predictionType === 'conversion' ? `${prediction.value || 0}%` :
                         prediction.predictionType === 'response_time' ? `${(prediction.value || 0).toFixed(1)}h` :
                         `${prediction.value || 0}`}
                      </div>
                      <div className="text-sm text-gray-600 dark:text-gray-400">{prediction.timeframe || 'Next period'}</div>
                    </div>
                    <div className="space-y-1">
                      {(prediction.reasoning || []).slice(0, 2).map((reason: string, idx: number) => (
                        <div key={idx} className="text-xs text-gray-500 flex items-start">
                          <span className="text-purple-500 mr-1">•</span>
                          <span>{reason}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </GlassCard>
          )}

          {/* Risk Assessment */}
          {analyticsData.riskAssessment && (
            <GlassCard className="p-6 border-orange-200 bg-gradient-to-r from-orange-50 to-red-50">
              <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
                <AlertTriangle className="w-5 h-5 mr-2 text-orange-600" />
                Risk Assessment
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <div className="flex items-center space-x-3 mb-4">
                    <div className={`w-12 h-12 rounded-full flex items-center justify-center font-bold text-white ${
                      analyticsData.riskAssessment.overallRisk === 'low' ? 'bg-green-500' :
                      analyticsData.riskAssessment.overallRisk === 'medium' ? 'bg-yellow-500' :
                      analyticsData.riskAssessment.overallRisk === 'high' ? 'bg-orange-500' :
                      'bg-red-500'
                    }`}>
                      {analyticsData.riskAssessment.riskScore || 0}
                    </div>
                    <div>
                      <div className="text-lg font-semibold capitalize">{analyticsData.riskAssessment.overallRisk || 'Unknown'} Risk</div>
                      <div className="text-sm text-gray-600 dark:text-gray-400">Overall Risk Level</div>
                    </div>
                  </div>

                  {analyticsData.riskAssessment.riskFactors && analyticsData.riskAssessment.riskFactors.length > 0 && (
                    <div>
                      <h5 className="font-medium text-gray-900 dark:text-white mb-2">Risk Factors:</h5>
                      <div className="space-y-2">
                        {analyticsData.riskAssessment.riskFactors.map((factor: any, idx: number) => (
                          <div key={idx} className="p-2 bg-white rounded border-l-4 border-red-400">
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-medium text-gray-900 dark:text-white">{factor.factor}</span>
                              <span className={`text-xs px-2 py-1 rounded ${
                                factor.impact === 'high' ? 'bg-red-100 text-red-800' :
                                factor.impact === 'medium' ? 'bg-yellow-100 text-yellow-800' :
                                'bg-gray-100 text-gray-800'
                              }`}>
                                {factor.impact}
                              </span>
                            </div>
                            <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{factor.description}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  {analyticsData.riskAssessment.opportunities && analyticsData.riskAssessment.opportunities.length > 0 && (
                    <div>
                      <h5 className="font-medium text-gray-900 dark:text-white mb-2 flex items-center">
                        <Target className="w-4 h-4 mr-1 text-green-600" />
                        Opportunities:
                      </h5>
                      <div className="space-y-2">
                        {analyticsData.riskAssessment.opportunities.map((opp: any, idx: number) => (
                          <div key={idx} className="p-2 bg-white rounded border-l-4 border-green-400">
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-medium text-gray-900 dark:text-white">{opp.opportunity}</span>
                              <span className={`text-xs px-2 py-1 rounded ${
                                opp.potential === 'high' ? 'bg-green-100 text-green-800' :
                                opp.potential === 'medium' ? 'bg-blue-100 text-blue-800' :
                                'bg-gray-100 text-gray-800'
                              }`}>
                                {opp.potential}
                              </span>
                            </div>
                            <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{opp.description}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {analyticsData.riskAssessment.recommendations && analyticsData.riskAssessment.recommendations.length > 0 && (
                    <div className="mt-4">
                      <h5 className="font-medium text-gray-900 dark:text-white mb-2">AI Recommendations:</h5>
                      <ul className="space-y-1">
                        {analyticsData.riskAssessment.recommendations.map((rec: string, idx: number) => (
                          <li key={idx} className="text-sm text-gray-600 dark:text-gray-400 flex items-start">
                            <CheckCircle className="w-4 h-4 text-green-500 mt-0.5 mr-2 flex-shrink-0" />
                            <span>{rec}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </GlassCard>
          )}

          {/* Trend Analysis */}
          {analyticsData.trendAnalysis && (
            <GlassCard className="p-6">
              <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
                <TrendingUp className="w-5 h-5 mr-2 text-blue-600" />
                Trend Analysis & Forecast
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(analyticsData.trendAnalysis.trends || []).map((trend: any, idx: number) => (
                  <div key={idx} className="p-4 bg-gradient-to-r from-blue-50 to-indigo-50 rounded-lg border border-blue-200">
                    <div className="flex items-center justify-between mb-2">
                      <h5 className="font-medium text-gray-900 dark:text-white capitalize">{trend.metric?.replace('_', ' ') || 'Metric'}</h5>
                      <div className={`flex items-center space-x-1 ${
                        trend.direction === 'increasing' ? 'text-green-600' :
                        trend.direction === 'decreasing' ? 'text-red-600' :
                        'text-gray-600 dark:text-gray-400'
                      }`}>
                        {trend.direction === 'increasing' ? <TrendingUp className="w-4 h-4" /> :
                         trend.direction === 'decreasing' ? <TrendingUp className="w-4 h-4 transform rotate-180" /> :
                         <Activity className="w-4 h-4" />}
                        <span className="text-sm font-medium capitalize">{trend.direction || 'stable'}</span>
                      </div>
                    </div>
                    <div className="text-sm text-gray-600 dark:text-gray-400 mb-2">
                      Strength: {((trend.strength || 0) * 100).toFixed(1)}%
                    </div>
                    <div className={`text-xs px-2 py-1 rounded ${
                      trend.significance === 'high' ? 'bg-red-100 text-red-800' :
                      trend.significance === 'medium' ? 'bg-yellow-100 text-yellow-800' :
                      'bg-green-100 text-green-800'
                    }`}>
                      {(trend.significance || 'low').toUpperCase()} SIGNIFICANCE
                    </div>
                  </div>
                ))}
              </div>

              {analyticsData.trendAnalysis.seasonality?.detected && (
                <div className="mt-4 p-4 bg-purple-50 rounded-lg border border-purple-200">
                  <div className="flex items-center space-x-2 mb-2">
                    <Layers className="w-4 h-4 text-purple-600" />
                    <span className="font-medium text-purple-900">Seasonality Detected</span>
                    <span className="text-xs bg-purple-100 text-purple-800 px-2 py-1 rounded">
                      {analyticsData.trendAnalysis.seasonality.confidence || 0}% confident
                    </span>
                  </div>
                  <p className="text-sm text-purple-800">{analyticsData.trendAnalysis.seasonality.pattern || 'Pattern detected'}</p>
                </div>
              )}
            </GlassCard>
          )}
        </div>
      )}

      {/* Key Metrics (computed from this contact's recorded activity) */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <GlassCard className="p-6">
          <div className="p-2 bg-blue-100 rounded-lg w-fit mb-3">
            <BarChart3 className="w-6 h-6 text-blue-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 dark:text-white">
            {typeof contact.aiScore === 'number' ? contact.aiScore : 'No data yet'}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">AI Score</p>
          {analyticsData?.predictions?.find((p: any) => p.predictionType === 'engagement') && (
            <p className="text-xs text-purple-600 mt-1">
              AI predicted engagement: {analyticsData.predictions.find((p: any) => p.predictionType === 'engagement')?.value}%
            </p>
          )}
        </GlassCard>

        <GlassCard className="p-6">
          <div className="p-2 bg-green-100 rounded-lg w-fit mb-3">
            <Target className="w-6 h-6 text-green-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 dark:text-white">
            {dataLoading ? '...' : stats.total > 0 ? stats.total : 'No data yet'}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">Recorded Interactions</p>
          {analyticsData?.predictions?.find((p: any) => p.predictionType === 'conversion') && (
            <p className="text-xs text-purple-600 mt-1">
              AI predicted conversion: {analyticsData.predictions.find((p: any) => p.predictionType === 'conversion')?.value}%
            </p>
          )}
        </GlassCard>

        <GlassCard className="p-6">
          <div className="p-2 bg-purple-100 rounded-lg w-fit mb-3">
            <Clock className="w-6 h-6 text-purple-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 dark:text-white">
            {dataLoading ? '...' : stats.last ? formatDate(stats.last) : 'No data yet'}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">Last Recorded Activity</p>
        </GlassCard>

        <GlassCard className="p-6">
          <div className="p-2 bg-yellow-100 rounded-lg w-fit mb-3">
            <Activity className="w-6 h-6 text-yellow-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 dark:text-white">
            {dataLoading ? '...' : stats.sentimentTotal > 0
              ? `${Math.round((stats.sentiments.positive / stats.sentimentTotal) * 100)}%`
              : 'No data yet'}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400">Positive Sentiment</p>
          {stats.sentimentTotal > 0 && (
            <p className="text-xs text-gray-500 mt-1">Based on {stats.sentimentTotal} journey events</p>
          )}
        </GlassCard>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <GlassCard className="p-6">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
            <Activity className="w-5 h-5 mr-2 text-blue-500" />
            Interactions per Month
          </h4>
          {stats.monthly.length === 0 ? (
            <p className="text-sm text-gray-500 py-16 text-center">No data yet for this period.</p>
          ) : (
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={stats.monthly}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="month" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" name="Interactions" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </GlassCard>

        <GlassCard className="p-6">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
            <BarChart3 className="w-5 h-5 mr-2 text-green-500" />
            Interactions by Channel / Type
          </h4>
          {stats.channels.length === 0 ? (
            <p className="text-sm text-gray-500 py-16 text-center">No data yet for this period.</p>
          ) : (
            <ResponsiveContainer width="100%" height={250}>
              <PieChart>
                <Pie
                  data={stats.channels}
                  cx="50%"
                  cy="50%"
                  innerRadius={60}
                  outerRadius={100}
                  dataKey="value"
                  label={({ name, value }) => `${name}: ${value}`}
                >
                  {stats.channels.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          )}
        </GlassCard>
      </div>
    </div>
  );
});
