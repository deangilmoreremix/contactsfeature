import React, { memo, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Contact } from '../../types/contact';
import { CommunicationOptimizer } from '../ai-sales-intelligence/CommunicationOptimizer';
import { DiscoveryQuestionsGenerator } from '../ai-sales-intelligence/DiscoveryQuestionsGenerator';
import { DealHealthPanel, type DealHealth } from '../ai-sales-intelligence/DealHealthPanel';
import { Settings, Brain } from 'lucide-react';

interface ContactSalesIntelligenceTabProps {
  contact: Contact;
  showAPIConfig: boolean;
  setShowAPIConfig: (show: boolean) => void;
  showAISettings: boolean;
  setShowAISettings: (show: boolean) => void;
}

interface DealRecord {
  id: string;
  stage: string | null;
  value: number | string | null;
  updated_at: string | null;
}

export const ContactSalesIntelligenceTab: React.FC<ContactSalesIntelligenceTabProps> = memo(({
  contact,
  setShowAPIConfig,
  setShowAISettings
}) => {
  const [dealRow, setDealRow] = useState<DealRecord | null>(null);
  const [dealLoading, setDealLoading] = useState(false);
  const [dealError, setDealError] = useState<string | null>(null);
  // Deal facts the deals table does not store; the user supplies them before running analysis.
  const [valueInput, setValueInput] = useState('');
  const [closeDate, setCloseDate] = useState('');
  const [stakeholdersInput, setStakeholdersInput] = useState('');

  useEffect(() => {
    let cancelled = false;
    setDealRow(null);
    setValueInput('');
    setDealError(null);
    if (!contact.id) return;
    setDealLoading(true);
    void (async () => {
      const { data, error } = await supabase
        .from('cf_deals')
        .select('id, stage, value, updated_at')
        .eq('contact_id', contact.id)
        .order('updated_at', { ascending: false })
        .limit(1)
        .returns<DealRecord[]>();
      if (cancelled) return;
      if (error) {
        setDealError(error.message);
      } else {
        const row = data?.[0] ?? null;
        setDealRow(row);
        if (row && Number(row.value) > 0) setValueInput(String(row.value));
      }
      setDealLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [contact.id]);

  const dealValue = Number(valueInput);
  const stakeholders = stakeholdersInput
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ name }));

  const copyReport = (health: DealHealth) => {
    const report = [
      `Deal Health Report for ${contact.name}`,
      '',
      `Overall Health Score: ${health.overall}/100`,
      `Risk Level: ${health.riskLevel}`,
      '',
      'Recommendations:',
      ...health.recommendations.map((r) => `- ${r}`),
      '',
      'Next Steps:',
      ...health.nextSteps.map((n) => `- ${n}`)
    ].join('\n');
    void navigator.clipboard.writeText(report);
  };

  return (
    <div className="p-6 space-y-6">
      {/* Hero Section */}
      <div className="bg-gradient-to-r from-blue-50 to-purple-50 dark:from-gray-800 dark:to-gray-700 rounded-xl p-6 border border-blue-200 dark:border-gray-700">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center">
              <Brain className="w-6 h-6 mr-3 text-blue-600" />
              AI Sales Intelligence Tools
            </h3>
            <p className="text-gray-600 dark:text-gray-400 dark:text-gray-300 mt-2">
              Advanced AI-powered tools for sales qualification, communication optimization, and deal analysis
            </p>
          </div>
          <div className="flex items-center space-x-2">
            <span className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">
              3 AI Tools Available
            </span>
            <button
              onClick={() => setShowAPIConfig(true)}
              className="p-2 bg-white/50 dark:bg-gray-700/50 hover:bg-white/70 dark:bg-gray-600/70 rounded-lg transition-colors"
              title="API Configuration"
            >
              <Settings className="w-4 h-4 text-gray-600 dark:text-gray-400" />
            </button>
            <button
              onClick={() => setShowAISettings(true)}
              className="p-2 bg-white/50 dark:bg-gray-700/50 hover:bg-white/70 dark:bg-gray-600/70 rounded-lg transition-colors"
              title="AI Settings"
            >
              <Brain className="w-4 h-4 text-gray-600 dark:text-gray-400" />
            </button>
          </div>
        </div>
      </div>


      {/* AI Tools Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Communication Optimizer Card */}
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm hover:shadow-md transition-all duration-300">
          <CommunicationOptimizer
            content={`Hello ${contact.firstName || contact.name.split(' ')[0]},\n\nI wanted to follow up on our previous conversation about opportunities at ${contact.company}.`}
            context={{
              type: 'email',
              recipient: {
                name: contact.name,
                role: contact.title,
                company: contact.company,
                relationship: contact.interestLevel === 'hot' ? 'champion' :
                              contact.interestLevel === 'medium' ? 'existing' : 'new'
              },
              purpose: 'follow_up',
              previousInteractions: 1
            }}
            onOptimize={(result) => {
              console.log('Communication optimized:', result);
            }}
            onApplyOptimization={() => {
              console.log('Optimization applied');
            }}
            onViewAnalytics={() => {
              console.log('Viewing analytics');
            }}
          />
        </div>

        {/* Discovery Questions Generator Card */}
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm hover:shadow-md transition-all duration-300">
          <DiscoveryQuestionsGenerator
            contact={{
              id: contact.id,
              name: contact.name,
              email: contact.email,
              company: contact.company,
              role: contact.title,
              industry: contact.industry || '',
              companySize: 100
            }}
            meetingContext={{
              type: 'discovery',
              duration: 30,
              objective: `Understand ${contact.firstName || contact.name.split(' ')[0]}'s needs and qualify the opportunity`,
              previousMeetings: 0
            }}
            onCopyQuestions={(questions) => {
              navigator.clipboard.writeText(questions.join('\n\n'));
              alert('Questions copied to clipboard!');
            }}
            onRegenerate={() => console.log('Regenerate questions')}
            onSaveTemplate={() => {
              alert('Question template saved!');
            }}
          />
        </div>

        {/* Deal Health Panel Card */}
        <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm hover:shadow-md transition-all duration-300">
          <div className="p-6 pb-0 space-y-3">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Deal details for analysis</h4>
            {dealLoading && <p className="text-xs text-gray-500">Loading deal...</p>}
            {dealError && <p role="alert" className="text-xs text-red-600">Could not load deal: {dealError}</p>}
            {!dealLoading && !dealError && !dealRow && (
              <p className="text-xs text-gray-500">No deal is recorded for this contact. Enter the details to analyze.</p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs text-gray-600 dark:text-gray-300">
                Deal value
                <input
                  type="number"
                  min="0"
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  className="mt-1 w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-sm"
                />
              </label>
              <label className="text-xs text-gray-600 dark:text-gray-300">
                Expected close date
                <input
                  type="date"
                  value={closeDate}
                  onChange={(e) => setCloseDate(e.target.value)}
                  className="mt-1 w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-sm"
                />
              </label>
              <label className="text-xs text-gray-600 dark:text-gray-300">
                Stakeholders (comma separated)
                <input
                  type="text"
                  value={stakeholdersInput}
                  onChange={(e) => setStakeholdersInput(e.target.value)}
                  className="mt-1 w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-sm"
                />
              </label>
            </div>
          </div>
          <DealHealthPanel
            deal={{
              id: dealRow?.id ?? contact.id,
              name: `${contact.firstName} ${contact.lastName}`.trim() || contact.name,
              ...(Number.isFinite(dealValue) && dealValue > 0 ? { value: dealValue } : {}),
              company: contact.company,
              stage: dealRow?.stage || contact.status || 'prospect',
              ...(closeDate ? { closeDate } : {}),
              stakeholders,
              ...(contact.updatedAt ? { lastActivity: contact.updatedAt } : {})
            }}
            onGenerateReport={copyReport}
          />
        </div>
      </div>
    </div>
  );
});