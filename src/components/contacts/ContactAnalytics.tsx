import React, { useState, useEffect, useCallback, useMemo, memo } from 'react';
import { GlassCard } from '../ui/GlassCard';
import { ModernButton } from '../ui/ModernButton';
import { Contact } from '../../types';
import { contactService } from '../../services/contactService';
import { aiJson } from '../../services/aiResponsesClient';
import { isDemoContact, demoActivities, demoPredictions, demoDelay } from '../../demo/demoFixtures';
import {
  deriveAnalytics, formatChange, CHANNEL_COLORS,
  type ActivityRow, type TimeRange,
} from '../../utils/contactAnalytics';
import {
  BarChart3, Clock, Target, Activity, Mail, Phone, Users,
  AlertTriangle, Download, RefreshCw, Sparkles, Brain, CheckCircle,
} from 'lucide-react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, ResponsiveContainer,
  PieChart, Pie, Cell, Area, AreaChart, Tooltip,
} from 'recharts';
import { ApiKeyRequired, useKeyError } from '../settings/ApiKeyRequired';

interface ContactAnalyticsProps {
  contact: Contact;
}

interface Prediction {
  predictionType: 'conversion' | 'response_time' | 'engagement';
  value: number;
  confidence: number;
  timeframe: string;
  reasoning: string[];
}

interface RiskAssessment {
  overallRisk: 'low' | 'medium' | 'high' | 'critical';
  riskScore: number;
  riskFactors: Array<{ factor: string; impact: 'low' | 'medium' | 'high'; description: string }>;
  opportunities: Array<{ opportunity: string; potential: 'low' | 'medium' | 'high'; description: string }>;
  recommendations: string[];
}

interface AIAnalysis {
  predictions: Prediction[];
  riskAssessment: RiskAssessment;
}

const impactLevel = { type: 'string', enum: ['low', 'medium', 'high'] } as const;

const ANALYSIS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['predictions', 'riskAssessment'],
  properties: {
    predictions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['predictionType', 'value', 'confidence', 'timeframe', 'reasoning'],
        properties: {
          predictionType: { type: 'string', enum: ['conversion', 'response_time', 'engagement'] },
          value: { type: 'number' },
          confidence: { type: 'number' },
          timeframe: { type: 'string' },
          reasoning: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    riskAssessment: {
      type: 'object',
      additionalProperties: false,
      required: ['overallRisk', 'riskScore', 'riskFactors', 'opportunities', 'recommendations'],
      properties: {
        overallRisk: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
        riskScore: { type: 'number' },
        riskFactors: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['factor', 'impact', 'description'],
            properties: { factor: { type: 'string' }, impact: impactLevel, description: { type: 'string' } },
          },
        },
        opportunities: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['opportunity', 'potential', 'description'],
            properties: { opportunity: { type: 'string' }, potential: impactLevel, description: { type: 'string' } },
          },
        },
        recommendations: { type: 'array', items: { type: 'string' } },
      },
    },
  },
} as const;

const SYSTEM_PROMPT = `You are a sales analytics assistant inside a CRM. You are given one contact and their real, logged interaction counts.
Produce three predictions (conversion = % chance to convert in the next 30 days, response_time = expected hours to reply, engagement = 0-100 score for next quarter) and a risk assessment.
Rules: base everything on the data provided. If there is little or no interaction history, say so in the reasoning, use low confidence, and do not invent history. Keep each reasoning point to one sentence. 3 predictions, max 4 risk factors, 3 opportunities, 4 recommendations.`;

const timeRanges: Array<{ value: TimeRange; label: string }> = [
  { value: '1m', label: 'Last Month' },
  { value: '3m', label: 'Last 3 Months' },
  { value: '6m', label: 'Last 6 Months' },
  { value: '1y', label: 'Last Year' },
];

const EmptyChart: React.FC<{ message: string }> = ({ message }) => (
  <div className="h-[250px] flex items-center justify-center text-sm text-gray-500 dark:text-gray-400">{message}</div>
);

export const ContactAnalytics: React.FC<ContactAnalyticsProps> = memo(({ contact }) => {
  const [timeRange, setTimeRange] = useState<TimeRange>('6m');
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AIAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const { keyError, captureKeyError, clearKeyError } = useKeyError();

  const loadActivities = useCallback(async () => {
    setLoadingData(true);
    setDataError(null);
    try {
      // Demo contacts show sample activity so the charts are populated; real contacts load logged activity.
      setActivities(isDemoContact(contact) ? demoActivities(contact) : await contactService.getContactActivities(contact.id));
    } catch (err) {
      console.error('Failed to load contact activities:', err);
      setActivities([]);
      setDataError('Could not load activity history for this contact.');
    } finally {
      setLoadingData(false);
    }
  }, [contact]);

  useEffect(() => {
    setAnalysis(null);
    loadActivities();
  }, [loadActivities]);

  const derived = useMemo(() => deriveAnalytics(activities, timeRange), [activities, timeRange]);

  const handleGeneratePredictions = async () => {
    setAnalyzing(true);
    setAnalysisError(null);
    clearKeyError();
    try {
      if (isDemoContact(contact)) {
        await demoDelay(1200);
        setAnalysis(demoPredictions());
        return;
      }
      const summary = {
        contact: {
          name: contact.name, title: contact.title, company: contact.company, industry: contact.industry,
          status: contact.status, interestLevel: contact.interestLevel, leadScore: contact.aiScore ?? null,
          sources: contact.sources, lastConnected: contact.lastConnected ?? null,
        },
        period: timeRanges.find((r) => r.value === timeRange)?.label,
        interactionsThisPeriod: derived.interactions,
        interactionsPreviousPeriod: derived.previousInteractions,
        byChannelThisPeriod: derived.byChannel,
        daysSinceLastInteraction: derived.lastInteractionDaysAgo,
      };
      const result = await aiJson<AIAnalysis>({
        task: 'analysis',
        instructions: SYSTEM_PROMPT,
        input: `Analyze this contact:\n${JSON.stringify(summary, null, 2)}`,
        schemaName: 'contact_analysis',
        schema: ANALYSIS_SCHEMA as unknown as Record<string, unknown>,
        maxOutputTokens: 6000,
      });
      setAnalysis(result);
    } catch (err) {
      console.error('Failed to generate predictions:', err);
      if (!captureKeyError(err)) setAnalysisError(err instanceof Error ? err.message : 'Failed to generate predictions');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleExport = () => {
    const rows: Array<[string, string | number]> = [
      ['Contact', contact.name],
      ['Period', timeRanges.find((r) => r.value === timeRange)?.label ?? timeRange],
      ['Interactions', derived.interactions],
      ['Previous period interactions', derived.previousInteractions],
      ...(Object.entries(derived.byChannel) as Array<[string, number]>).map(([k, v]): [string, number] => [`Channel: ${k}`, v]),
    ];
    const csv = rows.map(([k, v]) => `"${String(k).replace(/"/g, '""')}","${String(v).replace(/"/g, '""')}"`).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `analytics-${contact.name.replace(/\s+/g, '-').toLowerCase()}-${timeRange}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const interactionChange = formatChange(derived.interactions, derived.previousInteractions);
  const tiles = [
    { label: 'Interactions', value: derived.interactions, previous: derived.previousInteractions, icon: Activity, bg: 'bg-blue-100', fg: 'text-blue-600' },
    { label: 'Emails', value: derived.byChannel.email, previous: derived.previousByChannel.email, icon: Mail, bg: 'bg-green-100', fg: 'text-green-600' },
    { label: 'Calls', value: derived.byChannel.call, previous: derived.previousByChannel.call, icon: Phone, bg: 'bg-purple-100', fg: 'text-purple-600' },
    { label: 'Meetings', value: derived.byChannel.meeting, previous: derived.previousByChannel.meeting, icon: Users, bg: 'bg-yellow-100', fg: 'text-yellow-600' },
  ];

  const tableRows = [
    { metric: 'Total interactions', current: derived.interactions, previous: derived.previousInteractions },
    { metric: 'Emails', current: derived.byChannel.email, previous: derived.previousByChannel.email },
    { metric: 'Calls', current: derived.byChannel.call, previous: derived.previousByChannel.call },
    { metric: 'SMS', current: derived.byChannel.sms, previous: derived.previousByChannel.sms },
    { metric: 'Meetings', current: derived.byChannel.meeting, previous: derived.previousByChannel.meeting },
  ];

  const riskColor = (risk?: string) =>
    risk === 'low' ? 'bg-green-500' : risk === 'medium' ? 'bg-yellow-500' : risk === 'high' ? 'bg-orange-500' : 'bg-red-500';
  const levelBadge = (level: string, palette: 'risk' | 'opp') =>
    level === 'high'
      ? palette === 'risk' ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'
      : level === 'medium'
        ? palette === 'risk' ? 'bg-yellow-100 text-yellow-800' : 'bg-blue-100 text-blue-800'
        : 'bg-gray-100 text-gray-800';

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-2xl font-bold text-gray-900 dark:text-white">Contact Analytics</h3>
          <p className="text-gray-600 dark:text-gray-400">Logged activity for {contact.name}</p>
        </div>
        <div className="flex items-center space-x-3">
          <select
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value as TimeRange)}
            className="px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {timeRanges.map((range) => (
              <option key={range.value} value={range.value}>{range.label}</option>
            ))}
          </select>
          <ModernButton variant="outline" size="sm" className="flex items-center space-x-2" onClick={handleExport} disabled={!derived.hasData}>
            <Download className="w-4 h-4" />
            <span>Export</span>
          </ModernButton>
          <ModernButton variant="outline" size="sm" className="flex items-center space-x-2" onClick={loadActivities} loading={loadingData}>
            <RefreshCw className="w-4 h-4" />
            <span>Refresh</span>
          </ModernButton>
          <ModernButton variant="primary" size="sm" className="flex items-center space-x-2" onClick={handleGeneratePredictions} loading={analyzing}>
            <Brain className="w-4 h-4" />
            <span>{analyzing ? 'Analyzing...' : 'AI Predictions'}</span>
            <Sparkles className="w-3 h-3 text-yellow-300" />
          </ModernButton>
        </div>
      </div>

      {dataError && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{dataError}</div>
      )}
      {keyError ? <ApiKeyRequired error={keyError} /> : null}
      {analysisError && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">{analysisError}</div>
      )}

      {analysis && (
        <div className="space-y-6">
          <GlassCard className="p-6 bg-gradient-to-r from-blue-50 via-purple-50 to-green-50 border-blue-200">
            <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center">
              <Brain className="w-5 h-5 mr-2 text-purple-600" />
              Predictive Intelligence
              <Sparkles className="w-4 h-4 ml-2 text-yellow-500" />
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {analysis.predictions.map((p, i) => (
                <div key={i} className="p-4 bg-white rounded-lg border border-purple-200 shadow-sm">
                  <div className="flex items-center justify-between mb-3">
                    <h5 className="font-medium text-gray-900 capitalize">{p.predictionType.replace('_', ' ')}</h5>
                    <span className="text-xs bg-purple-100 text-purple-800 px-2 py-1 rounded-full">{Math.round(p.confidence)}% confident</span>
                  </div>
                  <div className="mb-3">
                    <div className="text-2xl font-bold text-purple-600">
                      {p.predictionType === 'conversion' ? `${Math.round(p.value)}%`
                        : p.predictionType === 'response_time' ? `${p.value.toFixed(1)}h`
                          : `${Math.round(p.value)}`}
                    </div>
                    <div className="text-sm text-gray-600">{p.timeframe}</div>
                  </div>
                  <div className="space-y-1">
                    {p.reasoning.slice(0, 3).map((reason, idx) => (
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

          <GlassCard className="p-6">
            <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
              <AlertTriangle className="w-5 h-5 mr-2 text-orange-500" />
              Risk Assessment
            </h4>
            <div className="flex items-center space-x-4 mb-4">
              <div className={`w-16 h-16 rounded-full flex items-center justify-center text-white text-xl font-bold ${riskColor(analysis.riskAssessment.overallRisk)}`}>
                {Math.round(analysis.riskAssessment.riskScore)}
              </div>
              <div className="text-lg font-semibold capitalize">{analysis.riskAssessment.overallRisk} risk</div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <h5 className="text-sm font-semibold text-gray-700 mb-2">Risk factors</h5>
                <div className="space-y-2">
                  {analysis.riskAssessment.riskFactors.map((f, i) => (
                    <div key={i} className="p-3 bg-gray-50 rounded-lg">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-gray-900">{f.factor}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${levelBadge(f.impact, 'risk')}`}>{f.impact}</span>
                      </div>
                      <p className="text-xs text-gray-600 mt-1">{f.description}</p>
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h5 className="text-sm font-semibold text-gray-700 mb-2">Opportunities</h5>
                <div className="space-y-2">
                  {analysis.riskAssessment.opportunities.map((o, i) => (
                    <div key={i} className="p-3 bg-gray-50 rounded-lg">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-gray-900">{o.opportunity}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${levelBadge(o.potential, 'opp')}`}>{o.potential}</span>
                      </div>
                      <p className="text-xs text-gray-600 mt-1">{o.description}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            {analysis.riskAssessment.recommendations.length > 0 && (
              <div className="mt-4">
                <h5 className="text-sm font-semibold text-gray-700 mb-2">Recommendations</h5>
                <ul className="space-y-1">
                  {analysis.riskAssessment.recommendations.map((rec, i) => (
                    <li key={i} className="text-sm text-gray-700 flex items-start">
                      <CheckCircle className="w-4 h-4 mr-2 mt-0.5 text-green-500 flex-shrink-0" />
                      {rec}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </GlassCard>
        </div>
      )}

      {!loadingData && !dataError && !derived.hasData && (
        <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800">
          No logged interactions for this contact yet. Metrics and charts fill in as emails, calls, SMS and meetings are logged.
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {tiles.map(({ label, value, previous, icon: Icon, bg, fg }) => {
          const change = formatChange(value, previous);
          return (
            <GlassCard key={label} className="p-6">
              <div className="flex items-center justify-between mb-3">
                <div className={`p-2 ${bg} rounded-lg`}><Icon className={`w-6 h-6 ${fg}`} /></div>
              </div>
              <p className="text-2xl font-bold text-gray-900 dark:text-white">{value}</p>
              <p className="text-sm text-gray-600 dark:text-gray-400">{label}</p>
              <p className={`text-xs mt-1 ${change.trend === 'up' ? 'text-green-600' : change.trend === 'down' ? 'text-red-600' : 'text-gray-500'}`}>
                {change.text} vs previous period
              </p>
            </GlassCard>
          );
        })}
      </div>

      <p className="text-sm text-gray-600 dark:text-gray-400 flex items-center">
        <Clock className="w-4 h-4 mr-2" />
        {derived.lastInteractionDaysAgo === null
          ? 'No interactions logged yet'
          : derived.lastInteractionDaysAgo === 0
            ? 'Last interaction: today'
            : `Last interaction: ${derived.lastInteractionDaysAgo} day${derived.lastInteractionDaysAgo === 1 ? '' : 's'} ago`}
      </p>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <GlassCard className="p-6">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
            <Activity className="w-5 h-5 mr-2 text-blue-500" />
            Engagement Trends
          </h4>
          {derived.monthly.length === 0 ? <EmptyChart message="No activity in this period" /> : (
            <ResponsiveContainer width="100%" height={250}>
              <AreaChart data={derived.monthly}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="month" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Area type="monotone" dataKey="email" stackId="1" stroke={CHANNEL_COLORS.email} fill={CHANNEL_COLORS.email} fillOpacity={0.6} />
                <Area type="monotone" dataKey="call" stackId="1" stroke={CHANNEL_COLORS.call} fill={CHANNEL_COLORS.call} fillOpacity={0.6} />
                <Area type="monotone" dataKey="sms" stackId="1" stroke={CHANNEL_COLORS.sms} fill={CHANNEL_COLORS.sms} fillOpacity={0.6} />
                <Area type="monotone" dataKey="meeting" stackId="1" stroke={CHANNEL_COLORS.meeting} fill={CHANNEL_COLORS.meeting} fillOpacity={0.6} />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </GlassCard>

        <GlassCard className="p-6">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
            <BarChart3 className="w-5 h-5 mr-2 text-green-500" />
            Channel Mix
          </h4>
          {derived.channels.length === 0 ? <EmptyChart message="No activity in this period" /> : (
            <ResponsiveContainer width="100%" height={250}>
              <PieChart>
                <Pie
                  data={derived.channels}
                  cx="50%" cy="50%" innerRadius={60} outerRadius={100}
                  dataKey="value" nameKey="name"
                  label={({ name, percent }) => `${name}: ${percent}%`}
                >
                  {derived.channels.map((entry) => <Cell key={entry.channel} fill={entry.color} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          )}
        </GlassCard>

        <GlassCard className="p-6 lg:col-span-2">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center">
            <Target className="w-5 h-5 mr-2 text-purple-500" />
            Interactions by Weekday
          </h4>
          {!derived.hasData ? <EmptyChart message="No activity in this period" /> : (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={derived.weekday}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="day" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="interactions" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </GlassCard>
      </div>

      <GlassCard className="p-6">
        <h4 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Detailed Metrics</h4>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 dark:border-gray-700">
                {['Metric', 'This Period', 'Previous Period', 'Change'].map((h) => (
                  <th key={h} className="text-left py-3 px-4 font-medium text-gray-700 dark:text-gray-300">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => {
                const change = formatChange(row.current, row.previous);
                return (
                  <tr key={row.metric} className="border-b border-gray-100">
                    <td className="py-3 px-4 font-medium text-gray-900 dark:text-white">{row.metric}</td>
                    <td className="py-3 px-4 text-gray-700 dark:text-gray-300">{row.current}</td>
                    <td className="py-3 px-4 text-gray-700 dark:text-gray-300">{row.previous}</td>
                    <td className={`py-3 px-4 font-medium ${change.trend === 'up' ? 'text-green-600' : change.trend === 'down' ? 'text-red-600' : 'text-gray-500'}`}>
                      {change.text}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-gray-500 mt-3">
          Overall: {interactionChange.text} vs the previous {timeRanges.find((r) => r.value === timeRange)?.label.toLowerCase()}.
        </p>
      </GlassCard>
    </div>
  );
});
